-- Wrong codes that people typed for the code that an account offers now (ADR-0119). A new code
-- starts without any.
CREATE TABLE chatapp_pairing_guesses (
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    sender TEXT NOT NULL,
    guesses INTEGER NOT NULL CHECK (guesses > 0),
    PRIMARY KEY (account_id, sender)
);
