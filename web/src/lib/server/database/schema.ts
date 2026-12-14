import { BINDING_VERIFICATION_SCHEMA_SQL } from "./schema-binding-verifications";
import { ALL_ADMIN_PERMISSIONS } from "@/lib/admin-permissions";
import { POSTGRESQL_COMMERCIAL_FEATURES_SCHEMA_SQL } from "./schema-commercial-features";
import { POSTGRESQL_IP_LIBRARY_SCHEMA_SQL } from "./schema-ip-library";
import { POSTGRESQL_SCHOOL_COMPUTE_SCHEMA_SQL } from "./schema-school-compute";
import { POSTGRESQL_SCHOOL_DOMAIN_SCHEMA_SQL } from "./schema-school-domain";
import { POSTGRESQL_TEACHING_LESSON_PLANS_SCHEMA_SQL } from "./schema-teaching-lesson-plans";
import { POSTGRESQL_TRIGGER_SCHEMA_SQL } from "./schema-triggers";
import { DRAMA_LAB_SCHEMA_SQL } from "./schema-drama-lab";
import { SCHEMA_CUSTOM_VOICES } from "./schema-custom-voices";
import { SCHEMA_OIDC } from "./schema-oidc";

import { REVERSE_PROMPT_HISTORY_SCHEMA_SQL } from "./schema-practice-reverse-prompt-history";
import { practiceImageToolSql } from "./practice-stats-sql";

const FULL_ADMIN_PERMISSIONS_JSON = JSON.stringify(ALL_ADMIN_PERMISSIONS);

export const POSTGRESQL_SCHEMA_SQL = `
${BINDING_VERIFICATION_SCHEMA_SQL}
${SCHEMA_OIDC}
CREATE TABLE IF NOT EXISTS schema_migrations (
    version text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION vozeb_pro_set_updated_at()
RETURNS trigger AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TABLE IF EXISTS check_ins;

CREATE TABLE IF NOT EXISTS entitlement_plans (
    id text PRIMARY KEY,
    name text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    daily_points numeric(18, 2) NOT NULL DEFAULT 0,
    limits jsonb NOT NULL DEFAULT '{}'::jsonb,
    features jsonb NOT NULL DEFAULT '[]'::jsonb,
    sort_order integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO entitlement_plans (id, name, enabled, limits, features, sort_order)
VALUES (
    'free',
    '免费版',
    true,
    '{"dailyPointSpend":0,"dailyApiCalls":0,"dailyImages":0,"dailyVideos":0,"dailyAudio":0,"dailyText":0}'::jsonb,
    '["system-api","points-wallet"]'::jsonb,
    0
)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE entitlement_plans ADD COLUMN IF NOT EXISTS daily_points numeric(18, 2) NOT NULL DEFAULT 0;

INSERT INTO entitlement_plans (id, name, enabled, limits, features, sort_order)
VALUES
(
    'creator',
    '创作者版',
    true,
    '{"dailyPointSpend":800,"dailyApiCalls":0,"dailyImages":80,"dailyVideos":12,"dailyAudio":0,"dailyText":200}'::jsonb,
    '["system-api","points-wallet","image-workbench","video-workbench","prompt-library"]'::jsonb,
    10
),
(
    'pro',
    '专业版',
    true,
    '{"dailyPointSpend":4000,"dailyApiCalls":0,"dailyImages":300,"dailyVideos":50,"dailyAudio":0,"dailyText":800}'::jsonb,
    '["system-api","points-wallet","image-workbench","video-workbench","prompt-library","priority-generation"]'::jsonb,
    20
)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS app_settings (
    id text PRIMARY KEY DEFAULT 'default',
    site jsonb NOT NULL DEFAULT '{}'::jsonb,
    registration_enabled boolean NOT NULL DEFAULT true,
    email_registration_enabled boolean NOT NULL DEFAULT false,
    free_daily_points_enabled boolean NOT NULL DEFAULT true,
    free_daily_points numeric(18, 2) NOT NULL DEFAULT 0,
    mail jsonb NOT NULL DEFAULT '{}'::jsonb,
    allow_user_api_config boolean NOT NULL DEFAULT false,
    model_point_costs jsonb NOT NULL DEFAULT '{}'::jsonb,
    generation_point_multipliers jsonb NOT NULL DEFAULT '{}'::jsonb,
    generation_cost_control jsonb NOT NULL DEFAULT '{}'::jsonb,
    data_lifecycle jsonb NOT NULL DEFAULT '{}'::jsonb,
    entitlements_enabled boolean NOT NULL DEFAULT false,
    default_plan_id text NOT NULL DEFAULT 'free' REFERENCES entitlement_plans(id),
    generation_concurrency jsonb NOT NULL DEFAULT '{}'::jsonb,
    generation_defaults jsonb NOT NULL DEFAULT '{}'::jsonb,
    payment_config jsonb NOT NULL DEFAULT '{}'::jsonb,
    logical_models jsonb NOT NULL DEFAULT '[]'::jsonb,
    default_models jsonb NOT NULL DEFAULT '{}'::jsonb,
    practice_default_models jsonb NOT NULL DEFAULT '{}'::jsonb,
    practice_workflow_models jsonb NOT NULL DEFAULT '{}'::jsonb,
    practice_model_pool jsonb DEFAULT NULL,
    practice_script_settings jsonb NOT NULL DEFAULT '{}'::jsonb,
    practice_module_visibility jsonb NOT NULL DEFAULT '{"canvas":false,"drama":false,"character":true,"scene":true,"prop":true,"storyboard-image":true,"storyboard-video":true,"dubbing":true}'::jsonb,
    agent_skills jsonb NOT NULL DEFAULT '[{"id":"ecommerce-image","name":"电商生图","description":"为商品主图、场景图和详情页视觉生成结构化方案。","instructions":"识别商品卖点、目标人群、平台与画幅。优先规划白底主图、核心卖点场景图、细节特写和详情页横幅；保持商品外观、材质、颜色、Logo 与包装一致。提示词必须写清主体、构图、光线、背景、镜头、商业质感、尺寸比例与禁止变形要求。","enabled":true,"keywords":["电商","商品","主图","详情页","淘宝","京东","亚马逊"]}]'::jsonb,
    feature_modules jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    settings_revision bigint NOT NULL DEFAULT 1,
    CONSTRAINT app_settings_singleton CHECK (id = 'default')
);

INSERT INTO app_settings (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS settings_revision bigint NOT NULL DEFAULT 1;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS agent_skills jsonb NOT NULL DEFAULT '[{"id":"ecommerce-image","name":"电商生图","description":"为商品主图、场景图和详情页视觉生成结构化方案。","instructions":"识别商品卖点、目标人群、平台与画幅。优先规划白底主图、核心卖点场景图、细节特写和详情页横幅；保持商品外观、材质、颜色、Logo 与包装一致。提示词必须写清主体、构图、光线、背景、镜头、商业质感、尺寸比例与禁止变形要求。","enabled":true,"keywords":["电商","商品","主图","详情页","淘宝","京东","亚马逊"]}]'::jsonb;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS logical_models jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS free_daily_points_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS free_daily_points numeric(18, 2) NOT NULL DEFAULT 0;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS generation_cost_control jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS data_lifecycle jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS practice_default_models jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS practice_workflow_models jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS practice_script_settings jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS practice_module_visibility jsonb NOT NULL DEFAULT '{"canvas":false,"drama":false,"character":true,"scene":true,"prop":true,"storyboard-image":true,"storyboard-video":true,"dubbing":true}'::jsonb;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS practice_model_pool jsonb DEFAULT NULL;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS feature_modules jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS voice_pricing jsonb NOT NULL DEFAULT '{"usdToCny":7.1,"pointsPerYuan":0}'::jsonb;

CREATE TABLE IF NOT EXISTS system_model_channels (
    id text PRIMARY KEY,
    name text NOT NULL,
    base_url text NOT NULL DEFAULT '',
    api_key_ciphertext text NOT NULL DEFAULT '',
    webhook_secret_ciphertext text NOT NULL DEFAULT '',
    api_format text NOT NULL DEFAULT 'openai',
    models jsonb NOT NULL DEFAULT '[]'::jsonb,
    enabled boolean NOT NULL DEFAULT true,
    purpose text NOT NULL DEFAULT 'shared',
    advanced_config jsonb,
    sort_order integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT system_model_channels_api_format CHECK (api_format IN ('openai', 'gemini'))
);
ALTER TABLE system_model_channels ADD COLUMN IF NOT EXISTS webhook_secret_ciphertext text NOT NULL DEFAULT '';
ALTER TABLE system_model_channels ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'shared';
ALTER TABLE system_model_channels ADD COLUMN IF NOT EXISTS practice_enabled boolean;
ALTER TABLE system_model_channels DROP CONSTRAINT IF EXISTS system_model_channels_purpose;
ALTER TABLE system_model_channels ADD CONSTRAINT system_model_channels_purpose CHECK (purpose IN ('production', 'open-source-practice', 'shared'));

CREATE SEQUENCE IF NOT EXISTS user_account_id_seq START WITH 1;

CREATE TABLE IF NOT EXISTS users (
    id text PRIMARY KEY,
    account_id bigint NOT NULL DEFAULT nextval('user_account_id_seq'),
    username text NOT NULL,
    email text,
    display_name text NOT NULL,
    bio text NOT NULL DEFAULT '',
    avatar_storage_key text,
    role text NOT NULL DEFAULT 'user',
    admin_permissions jsonb NOT NULL DEFAULT '[]'::jsonb,
    status text NOT NULL DEFAULT 'active',
    plan_id text NOT NULL DEFAULT 'free' REFERENCES entitlement_plans(id),
    points_balance numeric(18, 2) NOT NULL DEFAULT 0,
    password_hash text NOT NULL,
    mfa_secret_ciphertext text,
    mfa_enabled_at timestamptz,
    terms_version text,
    terms_url text,
    privacy_version text,
    privacy_url text,
    policy_accepted_at timestamptz,
    last_login_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT users_role CHECK (role IN ('admin', 'user')),
    CONSTRAINT users_admin_permissions_array CHECK (jsonb_typeof(admin_permissions) = 'array'),
    CONSTRAINT users_status CHECK (status IN ('active', 'disabled')),
    CONSTRAINT users_mfa_enabled_secret CHECK (mfa_enabled_at IS NULL OR mfa_secret_ciphertext IS NOT NULL),
    CONSTRAINT users_registration_consent_complete CHECK (
        (terms_version IS NULL AND terms_url IS NULL AND privacy_version IS NULL AND privacy_url IS NULL AND policy_accepted_at IS NULL)
        OR
        (terms_version IS NOT NULL AND terms_url IS NOT NULL AND privacy_version IS NOT NULL AND privacy_url IS NOT NULL AND policy_accepted_at IS NOT NULL)
    ),
    CONSTRAINT users_bio_length CHECK (char_length(bio) <= 160)
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS bio text NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_storage_key text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS account_id bigint;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_secret_ciphertext text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_enabled_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_permissions jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_version text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_url text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS privacy_version text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS privacy_url text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS policy_accepted_at timestamptz;

UPDATE users
SET admin_permissions = '${FULL_ADMIN_PERMISSIONS_JSON}'::jsonb
WHERE id = (
    SELECT id
    FROM users
    WHERE role = 'admin'
    ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, created_at ASC, id ASC
    LIMIT 1
)
AND NOT EXISTS (
    SELECT 1
    FROM users
    WHERE role = 'admin'
      AND status = 'active'
      AND admin_permissions @> '${FULL_ADMIN_PERMISSIONS_JSON}'::jsonb
);

WITH sequence_state AS (
    SELECT CASE WHEN is_called THEN last_value ELSE 0 END AS reserved_max FROM user_account_id_seq
), current_state AS (
    SELECT greatest(coalesce(max(account_id), 0), (SELECT reserved_max FROM sequence_state)) AS assigned_max FROM users
), missing_accounts AS (
    SELECT id, (SELECT assigned_max FROM current_state) + row_number() OVER (ORDER BY created_at ASC, id ASC) AS next_account_id
    FROM users
    WHERE account_id IS NULL
)
UPDATE users
SET account_id = missing_accounts.next_account_id
FROM missing_accounts
WHERE users.id = missing_accounts.id;

ALTER TABLE users ALTER COLUMN account_id SET DEFAULT nextval('user_account_id_seq');
ALTER TABLE users ALTER COLUMN account_id SET NOT NULL;

SELECT setval(
    'user_account_id_seq',
    greatest((SELECT last_value FROM user_account_id_seq), coalesce((SELECT max(account_id) FROM users), 1)),
    (SELECT is_called FROM user_account_id_seq) OR EXISTS (SELECT 1 FROM users)
);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_bio_length') THEN
        ALTER TABLE users ADD CONSTRAINT users_bio_length CHECK (char_length(bio) <= 160);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_registration_consent_complete') THEN
        ALTER TABLE users ADD CONSTRAINT users_registration_consent_complete CHECK (
            (terms_version IS NULL AND terms_url IS NULL AND privacy_version IS NULL AND privacy_url IS NULL AND policy_accepted_at IS NULL)
            OR
            (terms_version IS NOT NULL AND terms_url IS NOT NULL AND privacy_version IS NOT NULL AND privacy_url IS NOT NULL AND policy_accepted_at IS NOT NULL)
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_mfa_enabled_secret') THEN
        ALTER TABLE users ADD CONSTRAINT users_mfa_enabled_secret CHECK (mfa_enabled_at IS NULL OR mfa_secret_ciphertext IS NOT NULL);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_admin_permissions_array') THEN
        ALTER TABLE users ADD CONSTRAINT users_admin_permissions_array CHECK (jsonb_typeof(admin_permissions) = 'array');
    END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx ON users (lower(username));
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users (lower(email)) WHERE email IS NOT NULL AND email <> '';
CREATE UNIQUE INDEX IF NOT EXISTS users_account_id_idx ON users (account_id);
CREATE INDEX IF NOT EXISTS users_plan_id_idx ON users (plan_id);

CREATE TABLE IF NOT EXISTS sessions (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS account_deletion_requests (
    id text PRIMARY KEY,
    user_id text NOT NULL,
    username_snapshot text NOT NULL,
    display_name_snapshot text NOT NULL,
    email_snapshot text,
    status text NOT NULL DEFAULT 'pending',
    request_note text NOT NULL DEFAULT '',
    review_note text NOT NULL DEFAULT '',
    reviewed_by_user_id text,
    reviewed_by_username text,
    requested_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    handled_at timestamptz,
    CONSTRAINT account_deletion_requests_status CHECK (status IN ('pending', 'accepted', 'rejected', 'withdrawn'))
);

CREATE UNIQUE INDEX IF NOT EXISTS account_deletion_requests_user_pending_idx ON account_deletion_requests (user_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS account_deletion_requests_user_created_idx ON account_deletion_requests (user_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS account_deletion_requests_status_created_idx ON account_deletion_requests (status, requested_at DESC);

CREATE TABLE IF NOT EXISTS rate_limits (
    key_hash text PRIMARY KEY,
    request_count integer NOT NULL DEFAULT 0,
    reset_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rate_limits_reset_idx ON rate_limits (reset_at);

CREATE TABLE IF NOT EXISTS generation_tasks (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    task_type text NOT NULL,
    status text NOT NULL,
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    execution_profile text NOT NULL DEFAULT 'production',
    CONSTRAINT generation_tasks_type CHECK (task_type IN ('text', 'image', 'video', 'audio', 'agent', 'render')),
    CONSTRAINT generation_tasks_status CHECK (status IN ('pending', 'running', 'success', 'error', 'paused', 'cancelled'))
);

ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS school_id text;
CREATE INDEX IF NOT EXISTS vozeb_pro_generation_tasks_school_user_status_idx ON generation_tasks (school_id, user_id, task_type, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS generation_tasks_user_status_idx ON generation_tasks (user_id, task_type, status, updated_at DESC);
ALTER TABLE generation_tasks DROP CONSTRAINT IF EXISTS generation_tasks_type;
ALTER TABLE generation_tasks ADD CONSTRAINT generation_tasks_type CHECK (task_type IN ('text', 'image', 'video', 'audio', 'agent', 'render'));
ALTER TABLE generation_tasks DROP CONSTRAINT IF EXISTS generation_tasks_status;
ALTER TABLE generation_tasks ADD CONSTRAINT generation_tasks_status CHECK (status IN ('pending', 'running', 'success', 'error', 'paused', 'cancelled'));
CREATE INDEX IF NOT EXISTS generation_tasks_expires_idx ON generation_tasks (expires_at);
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS conversation_id text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS run_id text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS surface text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS project_id text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS parent_task_id text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS attempt_no integer;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS client_request_id text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS execution_profile text NOT NULL DEFAULT 'production';
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS execution_phase text NOT NULL DEFAULT 'created';
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS upstream_task_id text;
-- D6: 供应商请求 ID，与 upstream_task_id 分列。账单通常按请求 ID 对账；提交结果
-- 未知时可能只有请求 ID 而无任务 ID。纯加列、可空、无回填。见实施文档步骤 4。
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS upstream_request_id text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS channel_id text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS provider text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS query_path text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS next_poll_at timestamptz;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS last_poll_at timestamptz;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS last_upstream_status text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS result_payload jsonb;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS worker_id text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS lease_until timestamptz;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS last_heartbeat_at timestamptz;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS workflow_key text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS workflow_version integer;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS upstream_workflow_id text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS workflow_code text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS workflow_adapter_version integer;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS business_code text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS diagnostic_events jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS diagnostic_expires_at timestamptz;
CREATE INDEX IF NOT EXISTS generation_tasks_diagnostic_expiry_idx ON generation_tasks (diagnostic_expires_at) WHERE diagnostic_expires_at IS NOT NULL;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS task_origin text NOT NULL DEFAULT 'user';
ALTER TABLE generation_tasks DROP CONSTRAINT IF EXISTS generation_tasks_execution_phase;
ALTER TABLE generation_tasks ADD CONSTRAINT generation_tasks_execution_phase CHECK (execution_phase IN ('queued', 'created', 'submitting', 'submitted', 'polling', 'result_ready', 'persisting', 'cancel_requested', 'cancel_polling', 'needs_review', 'review_pending', 'reviewing', 'review_unavailable', 'completed'));
ALTER TABLE generation_tasks DROP CONSTRAINT IF EXISTS generation_tasks_execution_profile;
ALTER TABLE generation_tasks ADD CONSTRAINT generation_tasks_execution_profile CHECK (execution_profile IN ('production', 'open-source-practice'));
ALTER TABLE generation_tasks DROP CONSTRAINT IF EXISTS generation_tasks_task_origin;
ALTER TABLE generation_tasks ADD CONSTRAINT generation_tasks_task_origin CHECK (task_origin IN ('user', 'admin-workflow-test'));

DROP INDEX IF EXISTS generation_tasks_user_client_request_idx;
CREATE UNIQUE INDEX generation_tasks_user_client_request_idx ON generation_tasks (school_id, user_id, task_type, client_request_id, COALESCE(attempt_no, 0)) WHERE client_request_id IS NOT NULL AND client_request_id <> '';
CREATE UNIQUE INDEX IF NOT EXISTS generation_tasks_channel_upstream_idx ON generation_tasks (channel_id, upstream_task_id) WHERE channel_id IS NOT NULL AND channel_id <> '' AND upstream_task_id IS NOT NULL AND upstream_task_id <> '';
CREATE INDEX IF NOT EXISTS generation_tasks_conversation_idx ON generation_tasks (conversation_id, updated_at DESC) WHERE conversation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS generation_tasks_run_idx ON generation_tasks (run_id, updated_at DESC) WHERE run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS generation_tasks_workflow_idx ON generation_tasks (workflow_key, workflow_version, updated_at DESC) WHERE workflow_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS generation_tasks_user_project_idx ON generation_tasks (user_id, project_id, task_type, status) WHERE project_id IS NOT NULL;
DROP INDEX IF EXISTS generation_tasks_recovery_due_idx;
CREATE INDEX generation_tasks_recovery_due_idx ON generation_tasks (next_poll_at, lease_until, id) WHERE (status IN ('pending', 'running') AND execution_phase IN ('queued', 'created', 'submitting', 'submitted', 'polling', 'result_ready', 'persisting')) OR (status = 'cancelled' AND execution_phase IN ('cancel_requested', 'cancel_polling')) OR (task_type = 'agent' AND status = 'success' AND execution_phase IN ('review_pending', 'reviewing'));

CREATE TABLE IF NOT EXISTS generation_concurrency_reservations (
    user_id text NOT NULL,
    task_type text NOT NULL,
    request_id text NOT NULL,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (user_id, task_type, request_id),
    CONSTRAINT generation_concurrency_reservations_type CHECK (task_type IN ('text', 'image', 'video', 'audio', 'agent', 'render'))
);
CREATE INDEX IF NOT EXISTS generation_concurrency_reservations_expires_idx ON generation_concurrency_reservations (expires_at);

CREATE TABLE IF NOT EXISTS channel_concurrency_reservations (
    channel_id text NOT NULL,
    upstream_model text NOT NULL,
    request_id text NOT NULL,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (channel_id, upstream_model, request_id)
);
CREATE INDEX IF NOT EXISTS channel_concurrency_reservations_expires_idx ON channel_concurrency_reservations (expires_at);
CREATE INDEX IF NOT EXISTS channel_concurrency_reservations_slot_idx ON channel_concurrency_reservations (channel_id, upstream_model);

CREATE TABLE IF NOT EXISTS channel_rate_limits (
    channel_id text NOT NULL,
    upstream_model text NOT NULL,
    tokens double precision NOT NULL,
    updated_at timestamptz NOT NULL,
    PRIMARY KEY (channel_id, upstream_model)
);

CREATE TABLE IF NOT EXISTS generation_worker_heartbeats (
    worker_id text PRIMARY KEY,
    last_seen_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS generation_worker_heartbeats_seen_idx ON generation_worker_heartbeats (last_seen_at DESC);

CREATE TABLE IF NOT EXISTS generation_webhook_events (
    channel_id text NOT NULL,
    event_id text NOT NULL,
    upstream_task_id text NOT NULL,
    task_id text,
    task_type text,
    payload_hash text NOT NULL,
    signature_timestamp timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'received',
    conflict_count integer NOT NULL DEFAULT 0,
    last_conflict_payload_hash text,
    last_conflict_at timestamptz,
    received_at timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz,
    PRIMARY KEY (channel_id, event_id)
);

ALTER TABLE generation_webhook_events ADD COLUMN IF NOT EXISTS signature_timestamp timestamptz;
UPDATE generation_webhook_events SET signature_timestamp = COALESCE(signature_timestamp, received_at) WHERE signature_timestamp IS NULL;
ALTER TABLE generation_webhook_events ALTER COLUMN signature_timestamp SET NOT NULL;
ALTER TABLE generation_webhook_events ADD COLUMN IF NOT EXISTS conflict_count integer NOT NULL DEFAULT 0;
ALTER TABLE generation_webhook_events ADD COLUMN IF NOT EXISTS last_conflict_payload_hash text;
ALTER TABLE generation_webhook_events ADD COLUMN IF NOT EXISTS last_conflict_at timestamptz;

CREATE INDEX IF NOT EXISTS generation_webhook_events_received_idx ON generation_webhook_events (received_at DESC);

CREATE TABLE IF NOT EXISTS creative_conversations (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    surface text NOT NULL,
    source text NOT NULL DEFAULT 'agent',
    project_id text,
    title text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'active',
    context_summary text NOT NULL DEFAULT '',
    context_summary_through_sequence integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    last_message_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT creative_conversations_surface CHECK (surface IN ('chat', 'canvas', 'drama')),
    CONSTRAINT creative_conversations_source CHECK (source IN ('agent', 'image-workbench', 'video-workbench', 'canvas', 'drama')),
    CONSTRAINT creative_conversations_status CHECK (status IN ('active', 'archived'))
);
ALTER TABLE creative_conversations ADD COLUMN IF NOT EXISTS context_summary text NOT NULL DEFAULT '';
ALTER TABLE creative_conversations ADD COLUMN IF NOT EXISTS context_summary_through_sequence integer NOT NULL DEFAULT 0;
ALTER TABLE creative_conversations ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'agent';
ALTER TABLE creative_conversations ADD COLUMN IF NOT EXISTS school_id text;
UPDATE creative_conversations SET source = surface WHERE surface IN ('canvas', 'drama') AND source = 'agent';

CREATE INDEX IF NOT EXISTS vozeb_pro_creative_conversations_school_user_updated_idx ON creative_conversations (school_id, user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS creative_conversations_user_updated_idx ON creative_conversations (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS creative_conversations_user_source_idx ON creative_conversations (user_id, surface, source, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS creative_conversations_project_idx ON creative_conversations (user_id, surface, project_id, updated_at DESC) WHERE project_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS creative_messages (
    id text PRIMARY KEY,
    conversation_id text NOT NULL REFERENCES creative_conversations(id) ON DELETE CASCADE,
    sequence integer NOT NULL,
    role text NOT NULL,
    status text NOT NULL,
    content text NOT NULL DEFAULT '',
    run_id text,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT creative_messages_role CHECK (role IN ('user', 'assistant', 'system', 'tool')),
    CONSTRAINT creative_messages_status CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
    CONSTRAINT creative_messages_sequence CHECK (sequence > 0),
    UNIQUE (conversation_id, sequence)
);

CREATE INDEX IF NOT EXISTS creative_messages_conversation_sequence_idx ON creative_messages (conversation_id, sequence ASC);
CREATE INDEX IF NOT EXISTS creative_messages_run_idx ON creative_messages (run_id) WHERE run_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS creative_assets (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id text NOT NULL REFERENCES creative_conversations(id) ON DELETE CASCADE,
    message_id text REFERENCES creative_messages(id) ON DELETE SET NULL,
    source_run_id text,
    source_task_id text,
    parent_asset_id text REFERENCES creative_assets(id) ON DELETE SET NULL,
    ordinal integer NOT NULL DEFAULT 0,
    type text NOT NULL,
    status text NOT NULL DEFAULT 'ready',
    title text NOT NULL DEFAULT '',
    text_content text,
    storage_kind text,
    storage_key text,
    remote_url text,
    server_url text,
    mime_type text,
    width integer,
    height integer,
    duration_ms integer,
    bytes bigint,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT creative_assets_type CHECK (type IN ('text', 'image', 'video', 'audio')),
    CONSTRAINT creative_assets_status CHECK (status IN ('ready', 'failed', 'deleted')),
    CONSTRAINT creative_assets_storage_kind CHECK (storage_kind IS NULL OR storage_kind IN ('local', 'object', 'remote')),
    UNIQUE (source_run_id, source_task_id, ordinal)
);

CREATE INDEX IF NOT EXISTS creative_assets_conversation_idx ON creative_assets (conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS creative_assets_run_idx ON creative_assets (source_run_id, ordinal ASC) WHERE source_run_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS local_media_assets (
    storage_key text PRIMARY KEY,
    scope text NOT NULL,
    storage_class text NOT NULL,
    type text NOT NULL,
    owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    original_name text,
    source text NOT NULL DEFAULT '',
    conversation_id text,
    run_id text,
    task_id text,
    project_id text,
    mime_type text NOT NULL DEFAULT '',
    bytes bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz,
    CONSTRAINT local_media_assets_scope CHECK (scope IN ('generation', 'reference')),
    CONSTRAINT local_media_assets_class CHECK (storage_class IN ('temporary', 'permanent')),
    CONSTRAINT local_media_assets_type CHECK (type IN ('image', 'video', 'audio', 'attachment'))
);

CREATE INDEX IF NOT EXISTS local_media_assets_owner_created_idx ON local_media_assets (owner_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS local_media_assets_source_idx ON local_media_assets (source, created_at DESC);
CREATE INDEX IF NOT EXISTS local_media_assets_expires_idx ON local_media_assets (expires_at) WHERE expires_at IS NOT NULL;

ALTER TABLE local_media_assets ADD COLUMN IF NOT EXISTS storage_provider text NOT NULL DEFAULT 'local';
ALTER TABLE local_media_assets ADD COLUMN IF NOT EXISTS external_storage_id text;
ALTER TABLE local_media_assets ADD COLUMN IF NOT EXISTS external_object_key text;
ALTER TABLE local_media_assets ADD COLUMN IF NOT EXISTS external_synced_at timestamptz;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'local_media_assets_type') THEN
        ALTER TABLE local_media_assets DROP CONSTRAINT local_media_assets_type;
    END IF;
    ALTER TABLE local_media_assets ADD CONSTRAINT local_media_assets_type CHECK (type IN ('image', 'video', 'audio', 'attachment'));
END;
$$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'local_media_assets_storage_provider_check') THEN
        ALTER TABLE local_media_assets ADD CONSTRAINT local_media_assets_storage_provider_check CHECK (storage_provider IN ('local', 'object'));
    END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS local_media_assets_external_object_idx ON local_media_assets (external_storage_id, external_object_key) WHERE external_object_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS local_media_assets_local_created_idx ON local_media_assets (created_at DESC) WHERE storage_provider = 'local';
CREATE INDEX IF NOT EXISTS local_media_assets_local_filter_idx ON local_media_assets (storage_class, type, created_at DESC) WHERE storage_provider = 'local';

CREATE TABLE IF NOT EXISTS object_storage_settings (
    id text PRIMARY KEY DEFAULT 'default',
    enabled boolean NOT NULL DEFAULT false,
    endpoint text NOT NULL DEFAULT '',
    region text NOT NULL DEFAULT 'us-east-1',
    bucket text NOT NULL DEFAULT '',
    prefix text NOT NULL DEFAULT 'vozeb-pro',
    access_key_id_ciphertext text NOT NULL DEFAULT '',
    secret_access_key_ciphertext text NOT NULL DEFAULT '',
    force_path_style boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT object_storage_settings_singleton CHECK (id = 'default')
);

INSERT INTO object_storage_settings (id) VALUES ('default') ON CONFLICT (id) DO NOTHING;

DO $$
DECLARE
    legacy_name text := 'local_' || 'media_assets';
    target_name text := 'vozeb_pro_' || legacy_name;
BEGIN
    IF to_regclass('public.' || legacy_name) IS NOT NULL AND to_regclass('public.' || target_name) IS NOT NULL THEN
        EXECUTE format(
            'INSERT INTO %I (storage_key, scope, storage_class, type, owner_user_id, original_name, source, conversation_id, run_id, task_id, project_id, mime_type, bytes, created_at, expires_at)
             SELECT storage_key, scope, storage_class, type, owner_user_id, original_name, source, conversation_id, run_id, task_id, project_id, mime_type, bytes, created_at, expires_at
             FROM %I
             ON CONFLICT (storage_key) DO NOTHING',
            target_name,
            legacy_name
        );
    END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS creative_run_events (
    id bigserial PRIMARY KEY,
    run_id text NOT NULL,
    type text NOT NULL,
    data jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS creative_run_events_run_id_idx ON creative_run_events (run_id, id ASC);

CREATE TABLE IF NOT EXISTS canvas_projects (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title text NOT NULL,
    project_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    execution_profile text NOT NULL DEFAULT 'production',
    practice_source_work_id text,
    practice_source_version_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS vozeb_pro_canvas_projects_user_updated_idx ON canvas_projects (user_id, updated_at DESC);
ALTER TABLE canvas_projects ADD COLUMN IF NOT EXISTS school_id text;
ALTER TABLE canvas_projects ADD COLUMN IF NOT EXISTS execution_profile text NOT NULL DEFAULT 'production';
ALTER TABLE canvas_projects ADD COLUMN IF NOT EXISTS practice_source_work_id text;
ALTER TABLE canvas_projects ADD COLUMN IF NOT EXISTS practice_source_version_id text;
ALTER TABLE canvas_projects DROP CONSTRAINT IF EXISTS canvas_projects_execution_profile;
ALTER TABLE canvas_projects ADD CONSTRAINT canvas_projects_execution_profile CHECK (execution_profile IN ('production', 'open-source-practice'));
CREATE INDEX IF NOT EXISTS vozeb_pro_canvas_projects_school_user_profile_updated_idx ON canvas_projects (school_id, user_id, execution_profile, updated_at DESC);
CREATE INDEX IF NOT EXISTS vozeb_pro_canvas_projects_user_profile_updated_idx ON canvas_projects (user_id, execution_profile, updated_at DESC);

CREATE TABLE IF NOT EXISTS library_assets (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind text NOT NULL,
    title text NOT NULL,
    asset_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT library_assets_kind CHECK (kind IN ('text', 'image', 'video', 'audio'))
);
ALTER TABLE library_assets DROP CONSTRAINT IF EXISTS library_assets_kind;
ALTER TABLE library_assets ADD CONSTRAINT library_assets_kind CHECK (kind IN ('text', 'image', 'video', 'audio'));

CREATE INDEX IF NOT EXISTS library_assets_user_updated_idx ON library_assets (user_id, updated_at DESC);

ALTER TABLE canvas_projects ADD COLUMN IF NOT EXISTS school_id text;

CREATE TABLE IF NOT EXISTS drama_projects (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title text NOT NULL,
    status text NOT NULL DEFAULT 'active',
    project_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    execution_profile text NOT NULL DEFAULT 'production',
    practice_source_work_id text,
    practice_source_version_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT drama_projects_status CHECK (status IN ('active', 'archived'))
);

CREATE INDEX IF NOT EXISTS vozeb_pro_drama_projects_user_updated_idx ON drama_projects (user_id, updated_at DESC);
ALTER TABLE drama_projects ADD COLUMN IF NOT EXISTS school_id text;
ALTER TABLE drama_projects ADD COLUMN IF NOT EXISTS execution_profile text NOT NULL DEFAULT 'production';
ALTER TABLE drama_projects ADD COLUMN IF NOT EXISTS practice_source_work_id text;
ALTER TABLE drama_projects ADD COLUMN IF NOT EXISTS practice_source_version_id text;
ALTER TABLE drama_projects DROP CONSTRAINT IF EXISTS drama_projects_execution_profile;
ALTER TABLE drama_projects ADD CONSTRAINT drama_projects_execution_profile CHECK (execution_profile IN ('production', 'open-source-practice'));
CREATE INDEX IF NOT EXISTS vozeb_pro_drama_projects_school_user_profile_updated_idx ON drama_projects (school_id, user_id, execution_profile, updated_at DESC);
CREATE INDEX IF NOT EXISTS vozeb_pro_drama_projects_user_profile_updated_idx ON drama_projects (user_id, execution_profile, updated_at DESC);

ALTER TABLE drama_projects ADD COLUMN IF NOT EXISTS school_id text;

CREATE TABLE IF NOT EXISTS practice_sessions (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id text,
    project_kind text NOT NULL,
    module text NOT NULL,
    mode text NOT NULL DEFAULT 'workflow',
    title text NOT NULL DEFAULT '',
    client_request_id text NOT NULL,
    execution_profile text NOT NULL DEFAULT 'open-source-practice',
    prompt_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    input_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    task_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
    selected_logical_model_id text,
    error_code text,
    error_message text,
    status text NOT NULL DEFAULT 'queued',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT practice_sessions_project_kind CHECK (project_kind IN ('canvas', 'drama')),
    CONSTRAINT practice_sessions_module CHECK (module IN ('script', 'storyboard-image', 'storyboard-video', 'dubbing', 'music')),
    CONSTRAINT practice_sessions_mode CHECK (mode IN ('manual', 'workflow')),
    CONSTRAINT practice_sessions_profile CHECK (execution_profile = 'open-source-practice'),
    CONSTRAINT practice_sessions_status CHECK (status IN ('draft', 'queued', 'running', 'success', 'failed', 'cancelled'))
);
ALTER TABLE practice_sessions ADD COLUMN IF NOT EXISTS school_id text;
ALTER TABLE practice_sessions ADD COLUMN IF NOT EXISTS mode text;
ALTER TABLE practice_sessions ADD COLUMN IF NOT EXISTS selected_logical_model_id text;
    ALTER TABLE practice_sessions ADD COLUMN IF NOT EXISTS error_code text;
ALTER TABLE practice_sessions ADD COLUMN IF NOT EXISTS error_message text;
ALTER TABLE practice_sessions ADD COLUMN IF NOT EXISTS workflow_code text;
ALTER TABLE practice_sessions ADD COLUMN IF NOT EXISTS workflow_version integer;
ALTER TABLE practice_sessions ADD COLUMN IF NOT EXISTS workflow_config_fingerprint text;
ALTER TABLE practice_sessions ADD COLUMN IF NOT EXISTS workflow_adapter_version integer;
UPDATE practice_sessions SET mode = 'workflow' WHERE mode IS NULL;
ALTER TABLE practice_sessions ALTER COLUMN mode SET DEFAULT 'workflow';
ALTER TABLE practice_sessions ALTER COLUMN mode SET NOT NULL;
ALTER TABLE practice_sessions DROP CONSTRAINT IF EXISTS practice_sessions_mode;
ALTER TABLE practice_sessions ADD CONSTRAINT practice_sessions_mode CHECK (mode IN ('manual', 'workflow'));
ALTER TABLE practice_sessions DROP CONSTRAINT IF EXISTS practice_sessions_status;
ALTER TABLE practice_sessions ADD CONSTRAINT practice_sessions_status CHECK (status IN ('draft', 'queued', 'running', 'success', 'failed', 'cancelled'));
ALTER TABLE practice_sessions DROP CONSTRAINT IF EXISTS practice_sessions_module;
ALTER TABLE practice_sessions ADD CONSTRAINT practice_sessions_module CHECK (module IN ('script', 'character', 'scene', 'prop', 'storyboard-image', 'storyboard-video', 'dubbing', 'music'));
ALTER TABLE practice_sessions ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT '';
ALTER TABLE practice_sessions ADD COLUMN IF NOT EXISTS client_request_id text;
UPDATE practice_sessions SET client_request_id = id WHERE client_request_id IS NULL;
ALTER TABLE practice_sessions ALTER COLUMN client_request_id SET NOT NULL;
DROP INDEX IF EXISTS practice_sessions_user_request_idx;
CREATE UNIQUE INDEX IF NOT EXISTS practice_sessions_school_user_request_idx ON practice_sessions (school_id, user_id, client_request_id);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_sessions_school_user_updated_idx ON practice_sessions (school_id, user_id, updated_at DESC, id);
CREATE INDEX IF NOT EXISTS practice_sessions_user_updated_idx ON practice_sessions (user_id, updated_at DESC, id);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_sessions_school_project_updated_idx ON practice_sessions (school_id, user_id, project_kind, project_id, updated_at DESC, id);
CREATE INDEX IF NOT EXISTS practice_sessions_project_updated_idx ON practice_sessions (user_id, project_kind, project_id, updated_at DESC, id);

CREATE TABLE IF NOT EXISTS practice_copy_requests (
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_request_id text NOT NULL,
    source_work_id text NOT NULL,
    source_version_id text NOT NULL,
    project_kind text NOT NULL,
    project_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, client_request_id),
    CONSTRAINT practice_copy_requests_project_kind CHECK (project_kind IN ('canvas', 'drama'))
);
CREATE INDEX IF NOT EXISTS practice_copy_requests_project_idx ON practice_copy_requests (user_id, project_kind, project_id);

CREATE TABLE IF NOT EXISTS drama_project_versions (
    id text PRIMARY KEY,
    project_id text NOT NULL REFERENCES drama_projects(id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version integer NOT NULL,
    reason text NOT NULL DEFAULT '',
    snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, version)
);

CREATE INDEX IF NOT EXISTS drama_project_versions_user_created_idx ON drama_project_versions (user_id, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS email_codes (
    id text PRIMARY KEY,
    purpose text NOT NULL,
    email text NOT NULL,
    user_id text REFERENCES users(id) ON DELETE CASCADE,
    code_hash text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz,
    attempts integer NOT NULL DEFAULT 0,
    CONSTRAINT email_codes_purpose CHECK (purpose IN ('register', 'email-change', 'password-reset'))
);

ALTER TABLE email_codes ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS email_codes_lookup_idx ON email_codes (purpose, lower(email), expires_at);

CREATE TABLE IF NOT EXISTS quota_usage (
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date date NOT NULL,
    usage_kind text NOT NULL,
    points_spent numeric(18, 2) NOT NULL DEFAULT 0,
    units numeric(18, 2) NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, date, usage_kind),
    CONSTRAINT quota_usage_kind CHECK (usage_kind IN ('api', 'image', 'video', 'audio', 'text'))
);

CREATE INDEX IF NOT EXISTS quota_usage_date_idx ON quota_usage (date);

CREATE TABLE IF NOT EXISTS point_records (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type text NOT NULL,
    amount numeric(18, 2) NOT NULL,
    balance_after numeric(18, 2) NOT NULL,
    permanent_amount numeric(18, 2) NOT NULL DEFAULT 0,
    daily_amount numeric(18, 2) NOT NULL DEFAULT 0,
    permanent_balance_after numeric(18, 2) NOT NULL DEFAULT 0,
    daily_balance_after numeric(18, 2) NOT NULL DEFAULT 0,
    description text NOT NULL,
    model text,
    idempotency_key text,
    request_fingerprint text,
    source_record_id text,
    source_date date,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT point_records_type CHECK (type IN ('consume', 'refund', 'credit', 'admin-adjust'))
);

ALTER TABLE point_records ADD COLUMN IF NOT EXISTS permanent_amount numeric(18, 2) NOT NULL DEFAULT 0;
ALTER TABLE point_records ADD COLUMN IF NOT EXISTS daily_amount numeric(18, 2) NOT NULL DEFAULT 0;
ALTER TABLE point_records ADD COLUMN IF NOT EXISTS permanent_balance_after numeric(18, 2) NOT NULL DEFAULT 0;
ALTER TABLE point_records ADD COLUMN IF NOT EXISTS daily_balance_after numeric(18, 2) NOT NULL DEFAULT 0;
ALTER TABLE point_records ADD COLUMN IF NOT EXISTS idempotency_key text;
ALTER TABLE point_records ADD COLUMN IF NOT EXISTS request_fingerprint text;
ALTER TABLE point_records ADD COLUMN IF NOT EXISTS source_record_id text;
ALTER TABLE point_records ADD COLUMN IF NOT EXISTS source_date date;
UPDATE point_records
SET
    type = 'credit',
    permanent_amount = CASE WHEN permanent_amount = 0 THEN amount ELSE permanent_amount END,
    permanent_balance_after = CASE WHEN permanent_balance_after = 0 THEN balance_after ELSE permanent_balance_after END
WHERE type = 'check-in';
ALTER TABLE point_records DROP CONSTRAINT IF EXISTS point_records_type;
ALTER TABLE point_records ADD CONSTRAINT point_records_type CHECK (type IN ('consume', 'refund', 'credit', 'admin-adjust'));
CREATE INDEX IF NOT EXISTS point_records_user_created_idx ON point_records (user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS point_records_idempotency_idx ON point_records (idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';
CREATE UNIQUE INDEX IF NOT EXISTS point_records_refund_source_idx ON point_records (source_record_id) WHERE type = 'refund' AND source_record_id IS NOT NULL AND source_record_id <> '';

CREATE TABLE IF NOT EXISTS daily_plan_point_wallets (
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date date NOT NULL,
    plan_id text NOT NULL REFERENCES entitlement_plans(id),
    assignment_id text,
    granted_points numeric(18, 2) NOT NULL DEFAULT 0,
    remaining_points numeric(18, 2) NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, date),
    CONSTRAINT daily_plan_point_wallets_granted CHECK (granted_points >= 0),
    CONSTRAINT daily_plan_point_wallets_remaining CHECK (remaining_points >= 0 AND remaining_points <= granted_points)
);

CREATE INDEX IF NOT EXISTS daily_plan_point_wallets_assignment_idx ON daily_plan_point_wallets (assignment_id, date DESC);

CREATE TABLE IF NOT EXISTS billing_products (
    id text PRIMARY KEY,
    product_kind text NOT NULL DEFAULT 'plan',
    plan_id text REFERENCES entitlement_plans(id),
    name text NOT NULL,
    description text NOT NULL DEFAULT '',
    amount_cents bigint NOT NULL DEFAULT 0,
    currency text NOT NULL DEFAULT 'CNY',
    points_amount numeric(18, 2) NOT NULL DEFAULT 0,
    daily_points numeric(18, 2) NOT NULL DEFAULT 0,
    period_days integer NOT NULL DEFAULT 30,
    enabled boolean NOT NULL DEFAULT true,
    sort_order integer NOT NULL DEFAULT 0,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT billing_products_amount CHECK (amount_cents >= 0),
    CONSTRAINT billing_products_points CHECK (points_amount >= 0),
    CONSTRAINT billing_products_daily_points CHECK (daily_points >= 0),
    CONSTRAINT billing_products_kind CHECK (product_kind IN ('plan', 'points')),
    CONSTRAINT billing_products_period_days CHECK (period_days >= 0)
);

CREATE INDEX IF NOT EXISTS billing_products_plan_idx ON billing_products (plan_id, enabled, sort_order);
CREATE INDEX IF NOT EXISTS billing_products_enabled_idx ON billing_products (enabled, sort_order);

ALTER TABLE billing_products ADD COLUMN IF NOT EXISTS product_kind text NOT NULL DEFAULT 'plan';
ALTER TABLE billing_products ADD COLUMN IF NOT EXISTS daily_points numeric(18, 2) NOT NULL DEFAULT 0;
ALTER TABLE billing_products ALTER COLUMN plan_id DROP NOT NULL;
ALTER TABLE billing_products DROP CONSTRAINT IF EXISTS billing_products_kind;
ALTER TABLE billing_products ADD CONSTRAINT billing_products_kind CHECK (product_kind IN ('plan', 'points'));
ALTER TABLE billing_products DROP CONSTRAINT IF EXISTS billing_products_daily_points;
ALTER TABLE billing_products ADD CONSTRAINT billing_products_daily_points CHECK (daily_points >= 0);

INSERT INTO billing_products (id, plan_id, name, description, amount_cents, currency, points_amount, period_days, enabled, sort_order, metadata)
VALUES
(
    'creator-monthly',
    'creator',
    '创作者月卡',
    '适合个人创作者持续使用生图、视频和提示词工作流，包含创作者版权益与积分包。',
    990,
    'CNY',
    500,
    30,
    true,
    10,
    '{"highlight":"个人创作入门","recommended":true}'::jsonb
),
(
    'pro-monthly',
    'pro',
    '专业月卡',
    '适合高频创作、团队试运营和商业项目交付，包含专业版权益与更高积分包。',
    2990,
    'CNY',
    2000,
    30,
    true,
    20,
    '{"highlight":"高频商业创作"}'::jsonb
)
ON CONFLICT (id) DO NOTHING;

${POSTGRESQL_COMMERCIAL_FEATURES_SCHEMA_SQL}

CREATE TABLE IF NOT EXISTS billing_reconciliation_runs (
    id text PRIMARY KEY,
    provider text NOT NULL,
    source text NOT NULL DEFAULT 'csv',
    status text NOT NULL DEFAULT 'completed',
    total_rows integer NOT NULL DEFAULT 0,
    matched_rows integer NOT NULL DEFAULT 0,
    ok_rows integer NOT NULL DEFAULT 0,
    issue_rows integer NOT NULL DEFAULT 0,
    statement_paid_amount_cents bigint NOT NULL DEFAULT 0,
    statement_refunded_amount_cents bigint NOT NULL DEFAULT 0,
    local_matched_amount_cents bigint NOT NULL DEFAULT 0,
    difference_amount_cents bigint NOT NULL DEFAULT 0,
    imported_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
    imported_by_username text,
    file_name text,
    file_hash text,
    note text,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT billing_reconciliation_runs_status CHECK (status IN ('completed', 'failed')),
    CONSTRAINT billing_reconciliation_runs_source CHECK (source IN ('csv', 'provider-api', 'manual'))
);

CREATE INDEX IF NOT EXISTS billing_reconciliation_runs_created_idx ON billing_reconciliation_runs (created_at DESC);
CREATE INDEX IF NOT EXISTS billing_reconciliation_runs_provider_created_idx ON billing_reconciliation_runs (provider, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS billing_reconciliation_runs_provider_file_hash_idx ON billing_reconciliation_runs (provider, file_hash) WHERE file_hash IS NOT NULL AND file_hash <> '';

CREATE TABLE IF NOT EXISTS billing_reconciliation_rows (
    id text PRIMARY KEY,
    run_id text NOT NULL REFERENCES billing_reconciliation_runs(id) ON DELETE CASCADE,
    row_number integer NOT NULL,
    row_key text NOT NULL,
    provider text NOT NULL,
    order_no text,
    provider_order_id text,
    provider_payment_id text,
    statement_status text NOT NULL DEFAULT 'unknown',
    amount_cents bigint,
    currency text,
    local_order_id text REFERENCES billing_orders(id) ON DELETE SET NULL,
    local_order_no text,
    local_order_status text,
    local_amount_cents bigint,
    local_currency text,
    issue_codes jsonb NOT NULL DEFAULT '[]'::jsonb,
    issues jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT billing_reconciliation_rows_statement_status CHECK (statement_status IN ('paid', 'refunded', 'pending', 'failed', 'unknown'))
);

CREATE INDEX IF NOT EXISTS billing_reconciliation_rows_run_idx ON billing_reconciliation_rows (run_id, row_number ASC);
CREATE INDEX IF NOT EXISTS billing_reconciliation_rows_issue_codes_gin_idx ON billing_reconciliation_rows USING gin (issue_codes);

CREATE TABLE IF NOT EXISTS user_plan_assignments (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id text NOT NULL REFERENCES entitlement_plans(id),
    status text NOT NULL DEFAULT 'active',
    source text NOT NULL DEFAULT 'admin',
    source_id text,
    starts_at timestamptz NOT NULL DEFAULT now(),
    ends_at timestamptz,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT user_plan_assignments_status CHECK (status IN ('active', 'expired', 'canceled')),
    CONSTRAINT user_plan_assignments_source CHECK (source IN ('admin', 'order', 'cdk', 'system'))
);

CREATE INDEX IF NOT EXISTS user_plan_assignments_user_active_idx ON user_plan_assignments (user_id, status, starts_at DESC);
CREATE INDEX IF NOT EXISTS user_plan_assignments_plan_idx ON user_plan_assignments (plan_id, created_at DESC);
CREATE INDEX IF NOT EXISTS user_plan_assignments_source_idx ON user_plan_assignments (source, source_id);
CREATE UNIQUE INDEX IF NOT EXISTS user_plan_assignments_source_unique_idx ON user_plan_assignments (source, source_id) WHERE source_id IS NOT NULL AND source_id <> '';

CREATE TABLE IF NOT EXISTS payment_provider_events (
    id text PRIMARY KEY,
    provider text NOT NULL,
    event_id text,
    event_type text NOT NULL DEFAULT '',
    order_id text REFERENCES billing_orders(id) ON DELETE SET NULL,
    signature_valid boolean NOT NULL DEFAULT false,
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    processing_at timestamptz,
    processed_at timestamptz,
    error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE payment_provider_events ADD COLUMN IF NOT EXISTS processing_at timestamptz;

CREATE INDEX IF NOT EXISTS payment_provider_events_provider_created_idx ON payment_provider_events (provider, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS payment_provider_events_provider_event_idx ON payment_provider_events (provider, event_id) WHERE event_id IS NOT NULL AND event_id <> '';

CREATE TABLE IF NOT EXISTS cdk_codes (
    id text PRIMARY KEY,
    code_hash text NOT NULL UNIQUE,
    code_ciphertext text NOT NULL DEFAULT '',
    code_preview text NOT NULL,
    points numeric(18, 2) NOT NULL DEFAULT 0,
    max_redemptions integer NOT NULL DEFAULT 1,
    redeemed_count integer NOT NULL DEFAULT 0,
    status text NOT NULL DEFAULT 'active',
    note text NOT NULL DEFAULT '',
    expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT cdk_codes_status CHECK (status IN ('active', 'disabled')),
    CONSTRAINT cdk_codes_max_redemptions CHECK (max_redemptions >= 1)
);

CREATE INDEX IF NOT EXISTS cdk_codes_status_idx ON cdk_codes (status);
CREATE INDEX IF NOT EXISTS cdk_codes_status_created_idx ON cdk_codes (status, created_at DESC);

ALTER TABLE cdk_codes ADD COLUMN IF NOT EXISTS code_ciphertext text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS cdk_redemptions (
    cdk_code_id text NOT NULL REFERENCES cdk_codes(id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    redeemed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (cdk_code_id, user_id)
);

CREATE INDEX IF NOT EXISTS cdk_redemptions_user_id_idx ON cdk_redemptions (user_id);

CREATE TABLE IF NOT EXISTS announcements (
    id text PRIMARY KEY,
    title text NOT NULL,
    content text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    popup_home boolean NOT NULL DEFAULT false,
    popup_after_login boolean NOT NULL DEFAULT false,
    starts_at timestamptz,
    ends_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS announcements_visible_idx ON announcements (enabled, starts_at, ends_at);

CREATE TABLE IF NOT EXISTS prompts (
    id text PRIMARY KEY,
    scope text NOT NULL,
    owner_user_id text REFERENCES users(id) ON DELETE CASCADE,
    title text NOT NULL,
    cover_url text NOT NULL DEFAULT '',
    prompt text NOT NULL,
    tags jsonb NOT NULL DEFAULT '[]'::jsonb,
    category text NOT NULL DEFAULT '',
    preview text NOT NULL DEFAULT '',
    github_url text,
    source text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT prompts_scope CHECK (scope IN ('library', 'user'))
);

ALTER TABLE prompts ADD COLUMN IF NOT EXISTS published boolean NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS prompts_scope_updated_idx ON prompts (scope, updated_at DESC);
CREATE INDEX IF NOT EXISTS prompts_owner_updated_idx ON prompts (owner_user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS prompts_tags_gin_idx ON prompts USING gin (tags);

CREATE TABLE IF NOT EXISTS prompt_seed_sources (
    source text PRIMARY KEY,
    imported_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS generation_logs (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id text REFERENCES creative_conversations(id) ON DELETE SET NULL,
    username text NOT NULL,
    display_name text NOT NULL,
    kind text NOT NULL,
    source text NOT NULL,
    status text NOT NULL,
    title text NOT NULL,
    prompt text NOT NULL,
    model text NOT NULL DEFAULT '',
    summary text NOT NULL DEFAULT '',
    duration_ms integer NOT NULL DEFAULT 0,
    count integer NOT NULL DEFAULT 1,
    success_count integer NOT NULL DEFAULT 0,
    fail_count integer NOT NULL DEFAULT 0,
    request_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
    task_id text,
    error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    CONSTRAINT generation_logs_kind CHECK (kind IN ('image', 'video', 'audio', 'text')),
    CONSTRAINT generation_logs_status CHECK (status IN ('pending', 'success', 'failed'))
);
ALTER TABLE generation_logs ADD COLUMN IF NOT EXISTS conversation_id text REFERENCES creative_conversations(id) ON DELETE SET NULL;
ALTER TABLE generation_logs ADD COLUMN IF NOT EXISTS school_id text;
ALTER TABLE generation_logs ADD COLUMN IF NOT EXISTS practice_image_tool text;
WITH image_completions AS (
    SELECT task.id, task.user_id, task.school_id, (${practiceImageToolSql}) AS tool
    FROM generation_tasks task
    WHERE task.task_type = 'image' AND task.status = 'success' AND task.execution_profile = 'open-source-practice' AND task.school_id IS NOT NULL
)
UPDATE generation_logs log
SET school_id = completion.school_id, practice_image_tool = completion.tool
FROM image_completions completion
WHERE log.id = 'image-task:' || completion.id AND log.task_id = completion.id AND log.user_id = completion.user_id AND log.kind = 'image' AND log.source = 'practice'
  AND (log.school_id IS NULL OR log.school_id = completion.school_id)
  AND log.status = 'success' AND log.practice_image_tool IS NULL AND completion.tool IS NOT NULL;
ALTER TABLE generation_logs ADD COLUMN IF NOT EXISTS request_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE generation_logs DROP CONSTRAINT IF EXISTS generation_logs_kind;
ALTER TABLE generation_logs ADD CONSTRAINT generation_logs_kind CHECK (kind IN ('image', 'video', 'audio', 'text'));
UPDATE creative_conversations AS conversation
SET source = CASE WHEN log.source = 'video-workbench' THEN 'video-workbench' ELSE 'image-workbench' END
FROM generation_logs AS log
WHERE conversation.id = log.conversation_id
  AND conversation.surface = 'chat'
  AND conversation.source = 'agent'
  AND log.source IN ('image-workbench', 'video-workbench');

CREATE INDEX IF NOT EXISTS vozeb_pro_generation_logs_school_user_created_idx ON generation_logs (school_id, user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS generation_logs_user_created_idx ON generation_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS generation_logs_created_idx ON generation_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS generation_logs_admin_filter_idx ON generation_logs (kind, source, status, created_at DESC);
CREATE INDEX IF NOT EXISTS generation_logs_conversation_idx ON generation_logs (conversation_id, created_at DESC) WHERE conversation_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS generation_log_assets (
    id bigserial PRIMARY KEY,
    generation_log_id text NOT NULL REFERENCES generation_logs(id) ON DELETE CASCADE,
    type text NOT NULL,
    url text NOT NULL,
    remote_url text,
    server_url text,
    mime_type text,
    width integer,
    height integer,
    bytes bigint,
    sort_order integer NOT NULL DEFAULT 0,
    CONSTRAINT generation_log_assets_type CHECK (type IN ('image', 'video', 'audio'))
);

ALTER TABLE generation_log_assets DROP CONSTRAINT IF EXISTS generation_log_assets_type;
ALTER TABLE generation_log_assets ADD CONSTRAINT generation_log_assets_type CHECK (type IN ('image', 'video', 'audio'));

CREATE INDEX IF NOT EXISTS generation_log_assets_log_idx ON generation_log_assets (generation_log_id, sort_order);

CREATE TABLE IF NOT EXISTS audit_logs (
    id text PRIMARY KEY,
    action text NOT NULL,
    status text NOT NULL,
    actor_user_id text,
    actor_username text,
    actor_role text,
    actor_ip text,
    actor_user_agent text,
    target_type text,
    target_id text,
    target_label text,
    metadata jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT audit_logs_status CHECK (status IN ('success', 'failure')),
    CONSTRAINT audit_logs_actor_role CHECK (actor_role IS NULL OR actor_role IN ('admin', 'user'))
);

CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_action_idx ON audit_logs (action);
CREATE INDEX IF NOT EXISTS audit_logs_actor_user_idx ON audit_logs (actor_user_id);
CREATE INDEX IF NOT EXISTS audit_logs_target_idx ON audit_logs (target_type, target_id);

${POSTGRESQL_SCHOOL_DOMAIN_SCHEMA_SQL}

${POSTGRESQL_SCHOOL_COMPUTE_SCHEMA_SQL}

${POSTGRESQL_TEACHING_LESSON_PLANS_SCHEMA_SQL}

${POSTGRESQL_IP_LIBRARY_SCHEMA_SQL}

${DRAMA_LAB_SCHEMA_SQL}

${SCHEMA_CUSTOM_VOICES}

CREATE TABLE IF NOT EXISTS practice_script_projects (
    school_id text,
    id text PRIMARY KEY,
    owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title text NOT NULL,
    genre text,
    logline text,
    synopsis text,
    status text NOT NULL DEFAULT 'draft',
    source_type text NOT NULL DEFAULT 'idea',
    current_version_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS practice_script_versions (
    school_id text,
    id text PRIMARY KEY,
    project_id text NOT NULL REFERENCES practice_script_projects(id) ON DELETE CASCADE,
    owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version integer NOT NULL,
    document_json jsonb NOT NULL,
    source text NOT NULL,
    operation text,
    parent_version_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, version)
);
CREATE TABLE IF NOT EXISTS practice_script_entities (
    school_id text,
    id text NOT NULL,
    project_id text NOT NULL REFERENCES practice_script_projects(id) ON DELETE CASCADE,
    owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type text NOT NULL,
    name text NOT NULL,
    description text,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, id)
);
CREATE TABLE IF NOT EXISTS practice_script_stages (
    school_id text,
    project_id text NOT NULL REFERENCES practice_script_projects(id) ON DELETE CASCADE,
    owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stage_key text NOT NULL,
    status text NOT NULL,
    draft_json jsonb,
    confirmed_json jsonb,
    error_message text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, stage_key)
);
CREATE TABLE IF NOT EXISTS practice_script_agent_operations (
    school_id text,
    id text PRIMARY KEY,
    project_id text NOT NULL REFERENCES practice_script_projects(id) ON DELETE CASCADE,
    owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id text,
    base_version_id text,
    operation text NOT NULL,
    model_snapshot jsonb,
    skill_snapshot jsonb,
    workflow_snapshot jsonb,
    before_patch jsonb,
    proposed_patch jsonb,
    after_patch jsonb,
    status text NOT NULL,
    error_message text,
    created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE practice_script_projects ADD COLUMN IF NOT EXISTS school_id text;
ALTER TABLE practice_script_versions ADD COLUMN IF NOT EXISTS school_id text;
ALTER TABLE practice_script_entities ADD COLUMN IF NOT EXISTS school_id text;
ALTER TABLE practice_script_stages ADD COLUMN IF NOT EXISTS school_id text;
ALTER TABLE practice_script_agent_operations ADD COLUMN IF NOT EXISTS school_id text;
ALTER TABLE practice_script_projects ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'short_story';
ALTER TABLE practice_script_projects ADD COLUMN IF NOT EXISTS carrier_type text;
ALTER TABLE practice_script_projects ADD COLUMN IF NOT EXISTS main_genre text;
ALTER TABLE practice_script_projects ADD COLUMN IF NOT EXISTS secondary_genres jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE practice_script_projects ADD COLUMN IF NOT EXISTS project_parameters jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE practice_script_projects ADD COLUMN IF NOT EXISTS current_stage text NOT NULL DEFAULT 'project_planning';
ALTER TABLE practice_script_projects ADD COLUMN IF NOT EXISTS story_revision integer NOT NULL DEFAULT 1;
UPDATE practice_script_projects AS project
SET school_id = membership.school_id
FROM school_memberships AS membership
WHERE project.school_id IS NULL
  AND membership.user_id = project.owner_user_id
  AND membership.status = 'active';

CREATE TABLE IF NOT EXISTS practice_script_artifacts (
    id text PRIMARY KEY,
    school_id text NOT NULL,
    owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id text NOT NULL REFERENCES practice_script_projects(id) ON DELETE CASCADE,
    artifact_type text NOT NULL,
    artifact_key text NOT NULL,
    status text NOT NULL,
    version integer NOT NULL,
    content_json jsonb,
    content_text text,
    parent_artifact_id text,
    source_run_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, artifact_type, artifact_key, version)
);
CREATE TABLE IF NOT EXISTS practice_script_chapters (
    id text PRIMARY KEY, school_id text NOT NULL, owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id text NOT NULL REFERENCES practice_script_projects(id) ON DELETE CASCADE, volume_index integer, chapter_index integer NOT NULL,
    chapter_title text NOT NULL DEFAULT '', outline_json jsonb, content_text text, summary_text text, status text NOT NULL DEFAULT 'draft',
    version integer NOT NULL DEFAULT 1, source_run_id text, error_code text, error_message text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, chapter_index, version)
);
CREATE TABLE IF NOT EXISTS practice_script_chapter_events (
    id text PRIMARY KEY, school_id text NOT NULL, owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id text NOT NULL REFERENCES practice_script_projects(id) ON DELETE CASCADE, chapter_id text NOT NULL REFERENCES practice_script_chapters(id) ON DELETE CASCADE,
    event_index integer NOT NULL, event_type text NOT NULL, content text NOT NULL, character_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
    location_ids jsonb NOT NULL DEFAULT '[]'::jsonb, prop_ids jsonb NOT NULL DEFAULT '[]'::jsonb, timeline_key text, foreshadow_key text,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb, source_run_id text, UNIQUE (chapter_id, event_index)
);
CREATE TABLE IF NOT EXISTS practice_script_episodes (
    id text PRIMARY KEY, school_id text NOT NULL, owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id text NOT NULL REFERENCES practice_script_projects(id) ON DELETE CASCADE, episode_number integer NOT NULL, title text NOT NULL DEFAULT '',
    source_chapter_ids jsonb NOT NULL DEFAULT '[]'::jsonb, outline_json jsonb, script_document_json jsonb, status text NOT NULL DEFAULT 'draft',
    review_status text NOT NULL DEFAULT 'not_started', version integer NOT NULL DEFAULT 1, source_run_id text, error_code text, error_message text,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE (project_id, episode_number, version)
);
CREATE TABLE IF NOT EXISTS practice_script_shots (
    id text PRIMARY KEY, school_id text NOT NULL, owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id text NOT NULL REFERENCES practice_script_projects(id) ON DELETE CASCADE, episode_id text NOT NULL REFERENCES practice_script_episodes(id) ON DELETE CASCADE,
    scene_id text NOT NULL, shot_number integer NOT NULL, visual_description text NOT NULL, shot_size text NOT NULL, camera_angle text NOT NULL,
    composition text NOT NULL, camera_movement text NOT NULL, character_ids jsonb NOT NULL DEFAULT '[]'::jsonb, action_text text NOT NULL,
    emotion_text text NOT NULL, dialogue_text text, narration_text text, sound_note text, duration_seconds numeric(10, 2) NOT NULL,
    continuity_note text, character_asset_ids jsonb NOT NULL DEFAULT '[]'::jsonb, location_asset_id text, prop_asset_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
    status text NOT NULL DEFAULT 'draft', version integer NOT NULL DEFAULT 1, source_run_id text, error_code text, error_message text,
    UNIQUE (episode_id, scene_id, shot_number, version)
);
CREATE TABLE IF NOT EXISTS practice_script_prompt_assets (
    id text PRIMARY KEY, school_id text NOT NULL, owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id text NOT NULL REFERENCES practice_script_projects(id) ON DELETE CASCADE, asset_type text NOT NULL, canonical_name text NOT NULL,
    aliases jsonb NOT NULL DEFAULT '[]'::jsonb, base_description text NOT NULL DEFAULT '', base_prompt text NOT NULL DEFAULT '', variants jsonb NOT NULL DEFAULT '[]'::jsonb,
    status text NOT NULL DEFAULT 'draft', version integer NOT NULL DEFAULT 1, source_run_id text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, asset_type, canonical_name, version)
);
CREATE TABLE IF NOT EXISTS practice_script_asset_occurrences (
    id text PRIMARY KEY, school_id text NOT NULL, owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id text NOT NULL REFERENCES practice_script_projects(id) ON DELETE CASCADE, asset_id text NOT NULL REFERENCES practice_script_prompt_assets(id) ON DELETE CASCADE,
    chapter_id text, episode_id text, scene_id text, shot_id text, context_note text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS practice_script_agent_profiles (
    agent_key text PRIMARY KEY, name text NOT NULL, enabled boolean NOT NULL DEFAULT true, primary_logical_model_id text NOT NULL DEFAULT '',
    fallback_logical_model_id text NOT NULL DEFAULT '', endpoint_id text, temperature numeric(4, 3), reasoning_mode text NOT NULL DEFAULT 'medium',
    output_policy jsonb NOT NULL DEFAULT '{}'::jsonb, timeout_config jsonb NOT NULL DEFAULT '{}'::jsonb, batch_config jsonb NOT NULL DEFAULT '{}'::jsonb,
    tool_allowlist jsonb NOT NULL DEFAULT '[]'::jsonb, skill_bindings jsonb NOT NULL DEFAULT '[]'::jsonb, version integer NOT NULL DEFAULT 1,
    updated_by text, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS practice_script_skills (
    id text PRIMARY KEY, name text NOT NULL, description text NOT NULL DEFAULT '', category text NOT NULL, enabled boolean NOT NULL DEFAULT true,
    applicable_agents jsonb NOT NULL DEFAULT '[]'::jsonb, current_version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS practice_script_skill_versions (
    skill_id text NOT NULL REFERENCES practice_script_skills(id) ON DELETE CASCADE, version integer NOT NULL, markdown_content text NOT NULL,
    input_contract jsonb NOT NULL DEFAULT '{}'::jsonb, output_contract jsonb NOT NULL DEFAULT '{}'::jsonb, quality_checklist jsonb NOT NULL DEFAULT '[]'::jsonb,
    content_hash text NOT NULL, source_url text, source_license text, created_by text, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (skill_id, version)
);
CREATE TABLE IF NOT EXISTS practice_script_chat_sessions (
    id text PRIMARY KEY, school_id text NOT NULL, owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id text NOT NULL REFERENCES practice_script_projects(id) ON DELETE CASCADE, title text NOT NULL DEFAULT '新对话', status text NOT NULL DEFAULT 'active',
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz
);
ALTER TABLE practice_script_chat_sessions ADD COLUMN IF NOT EXISTS is_primary boolean NOT NULL DEFAULT false;
WITH ranked AS (
    SELECT id, row_number() OVER (PARTITION BY project_id ORDER BY updated_at DESC, created_at DESC, id DESC) AS rank
    FROM practice_script_chat_sessions WHERE deleted_at IS NULL
)
UPDATE practice_script_chat_sessions AS session SET is_primary = (ranked.rank = 1)
FROM ranked WHERE session.id = ranked.id;
CREATE UNIQUE INDEX IF NOT EXISTS vozeb_pro_practice_script_chat_sessions_primary_idx ON practice_script_chat_sessions (project_id) WHERE is_primary = true AND deleted_at IS NULL;
CREATE TABLE IF NOT EXISTS practice_script_runs (
    id text PRIMARY KEY, school_id text NOT NULL, owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id text NOT NULL REFERENCES practice_script_projects(id) ON DELETE CASCADE, chat_session_id text REFERENCES practice_script_chat_sessions(id) ON DELETE SET NULL,
    run_type text NOT NULL, stage_key text, status text NOT NULL, client_request_id text NOT NULL, config_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
    progress_json jsonb NOT NULL DEFAULT '{}'::jsonb, started_at timestamptz, completed_at timestamptz, last_event_sequence integer NOT NULL DEFAULT 0,
    error_code text, error_message text, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (school_id, owner_user_id, client_request_id)
);
CREATE TABLE IF NOT EXISTS practice_script_chat_messages (
    id text PRIMARY KEY, session_id text NOT NULL REFERENCES practice_script_chat_sessions(id) ON DELETE CASCADE, project_id text NOT NULL REFERENCES practice_script_projects(id) ON DELETE CASCADE,
    role text NOT NULL, agent_key text, public_content text NOT NULL, source_run_id text REFERENCES practice_script_runs(id) ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE practice_script_chat_messages ADD COLUMN IF NOT EXISTS client_request_id text;
CREATE UNIQUE INDEX IF NOT EXISTS vozeb_pro_practice_script_chat_messages_request_idx ON practice_script_chat_messages (session_id, client_request_id) WHERE client_request_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS practice_script_run_items (
    id text PRIMARY KEY, run_id text NOT NULL REFERENCES practice_script_runs(id) ON DELETE CASCADE, item_type text NOT NULL, item_key text NOT NULL,
    status text NOT NULL DEFAULT 'queued', attempt_no integer NOT NULL DEFAULT 0, artifact_id text, error_code text, error_message text,
    started_at timestamptz, completed_at timestamptz, UNIQUE (run_id, item_type, item_key, attempt_no)
);
CREATE TABLE IF NOT EXISTS practice_script_run_events (
    id text PRIMARY KEY, run_id text NOT NULL REFERENCES practice_script_runs(id) ON DELETE CASCADE, sequence integer NOT NULL,
    public_event_type text NOT NULL, public_payload jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (run_id, sequence)
);
CREATE TABLE IF NOT EXISTS practice_script_confirmations (
    id text PRIMARY KEY, school_id text NOT NULL, owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id text NOT NULL REFERENCES practice_script_projects(id) ON DELETE CASCADE, stage_key text NOT NULL, artifact_versions jsonb NOT NULL DEFAULT '[]'::jsonb,
    source_run_id text, confirmed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_artifacts_scope_idx ON practice_script_artifacts (school_id, owner_user_id, project_id, artifact_type, artifact_key, version DESC);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_chapters_scope_idx ON practice_script_chapters (school_id, owner_user_id, project_id, chapter_index, version DESC);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_episodes_scope_idx ON practice_script_episodes (school_id, owner_user_id, project_id, episode_number, version DESC);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_shots_episode_idx ON practice_script_shots (school_id, owner_user_id, project_id, episode_id, shot_number);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_prompt_assets_scope_idx ON practice_script_prompt_assets (school_id, owner_user_id, project_id, asset_type, canonical_name);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_chat_sessions_scope_idx ON practice_script_chat_sessions (school_id, owner_user_id, project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_runs_scope_idx ON practice_script_runs (school_id, owner_user_id, project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_run_items_run_idx ON practice_script_run_items (run_id, status, item_key);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_run_events_run_sequence_idx ON practice_script_run_events (run_id, sequence);

CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_projects_school_owner_updated_idx ON practice_script_projects (school_id, owner_user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_versions_school_project_created_idx ON practice_script_versions (school_id, owner_user_id, project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_entities_school_project_type_idx ON practice_script_entities (school_id, owner_user_id, project_id, type, name);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_stages_school_project_updated_idx ON practice_script_stages (school_id, owner_user_id, project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_agent_operations_school_project_created_idx ON practice_script_agent_operations (school_id, owner_user_id, project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_projects_owner_updated_idx ON practice_script_projects (owner_user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_versions_project_created_idx ON practice_script_versions (owner_user_id, project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_entities_project_type_idx ON practice_script_entities (owner_user_id, project_id, type, name);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_stages_project_updated_idx ON practice_script_stages (owner_user_id, project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_script_agent_operations_project_created_idx ON practice_script_agent_operations (owner_user_id, project_id, created_at DESC);
DROP TRIGGER IF EXISTS practice_script_projects_set_updated_at ON practice_script_projects;
CREATE TRIGGER practice_script_projects_set_updated_at BEFORE UPDATE ON practice_script_projects FOR EACH ROW EXECUTE FUNCTION vozeb_pro_set_updated_at();
DROP TRIGGER IF EXISTS practice_script_entities_set_updated_at ON practice_script_entities;
CREATE TRIGGER practice_script_entities_set_updated_at BEFORE UPDATE ON practice_script_entities FOR EACH ROW EXECUTE FUNCTION vozeb_pro_set_updated_at();
DROP TRIGGER IF EXISTS practice_script_stages_set_updated_at ON practice_script_stages;
CREATE TRIGGER practice_script_stages_set_updated_at BEFORE UPDATE ON practice_script_stages FOR EACH ROW EXECUTE FUNCTION vozeb_pro_set_updated_at();

${REVERSE_PROMPT_HISTORY_SCHEMA_SQL}

CREATE TABLE IF NOT EXISTS practice_storyboard_drafts (
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    school_id text NOT NULL,
    id text NOT NULL,
    title text NOT NULL,
    revision integer NOT NULL,
    draft jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, school_id, id)
);
CREATE INDEX IF NOT EXISTS vozeb_pro_practice_storyboard_owner_updated_idx
    ON practice_storyboard_drafts (user_id, school_id, updated_at DESC, id DESC);
${POSTGRESQL_TRIGGER_SCHEMA_SQL}

INSERT INTO schema_migrations (version)
VALUES ('20260709_postgresql_commercial_base'), ('20260709_billing_foundation'), ('20260709_billing_checkout'), ('20260709_commercial_seed_products'), ('20260709_vozeb_pro_table_prefix'), ('20260711_generation_tasks'), ('20260716_billing_reconciliation'), ('20260725_account_deletion_requests'), ('20260726_promotion_coupon_commerce'), ('20260727_referral_growth_rewards'), ('20260727_work_publications'), ('20260727_work_community'), ('20260728_user_blocks'), ('20260820_drama_lab_integration'), ('20260908_official_work_publication'), ('20260911_practice_script_module'), ('20260913_practice_screenwriter_agent')
ON CONFLICT (version) DO NOTHING;
`;
