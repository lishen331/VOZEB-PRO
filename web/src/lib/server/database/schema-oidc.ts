export const SCHEMA_OIDC = `
CREATE TABLE IF NOT EXISTS oidc_authorization_codes (
    id TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL,
    client_id TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    nonce TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS vozeb_pro_oidc_authorization_codes_expires_idx ON oidc_authorization_codes (expires_at);
CREATE INDEX IF NOT EXISTS vozeb_pro_oidc_authorization_codes_user_idx ON oidc_authorization_codes (user_id, created_at DESC);
`;
