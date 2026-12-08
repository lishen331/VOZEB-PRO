import { createHash, randomBytes } from "node:crypto";

import { ensurePostgresSchema, postgresQuery } from "./database/postgres";
import { oidcAuthorizationCodeTtlMs } from "./oidc";

function hashAuthorizationCode(code: string) {
    return createHash("sha256").update(code).digest("hex");
}

export type OidcAuthorizationCodeInput = {
    userId: string;
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    nonce: string;
};

/** 生成一次性授权码，只把哈希落库；返回明文给授权端点拼回跳地址。 */
export async function createOidcAuthorizationCode(input: OidcAuthorizationCodeInput) {
    await ensurePostgresSchema();
    const code = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + oidcAuthorizationCodeTtlMs());
    // 顺手清掉该用户已过期的旧码，避免表无限增长；按 user_id 定向删除，不扫全表，也不依赖定时任务。
    await postgresQuery("DELETE FROM oidc_authorization_codes WHERE user_id = $1 AND expires_at < now()", [input.userId]);
    await postgresQuery(
        `INSERT INTO oidc_authorization_codes (id, code_hash, user_id, client_id, redirect_uri, code_challenge, nonce, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [randomBytes(16).toString("hex"), hashAuthorizationCode(code), input.userId, input.clientId, input.redirectUri, input.codeChallenge, input.nonce, expiresAt],
    );
    return { code, expiresInSeconds: Math.floor(oidcAuthorizationCodeTtlMs() / 1000) };
}

export type OidcAuthorizationCodeRecord = {
    userId: string;
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    nonce: string;
};

/**
 * 原子消费授权码：只有未使用且未过期的那一次 UPDATE 会返回行，
 * 天然满足“一次性”，并发重放不会都成功。
 */
export async function consumeOidcAuthorizationCode(code: string): Promise<OidcAuthorizationCodeRecord | null> {
    await ensurePostgresSchema();
    const result = await postgresQuery<{ user_id: string; client_id: string; redirect_uri: string; code_challenge: string; nonce: string }>(
        `UPDATE oidc_authorization_codes
            SET used_at = now()
          WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now()
      RETURNING user_id, client_id, redirect_uri, code_challenge, nonce`,
        [hashAuthorizationCode(code)],
    );
    const row = result.rows[0];
    if (!row) return null;
    return { userId: row.user_id, clientId: row.client_id, redirectUri: row.redirect_uri, codeChallenge: row.code_challenge, nonce: row.nonce };
}
