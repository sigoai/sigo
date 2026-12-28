ALTER TABLE chatapp_accounts ADD COLUMN connection_state TEXT NOT NULL DEFAULT 'connecting'
    CHECK (connection_state IN ('connecting', 'connected', 'rejected', 'webhook', 'polling'));
