CREATE TABLE IF NOT EXISTS identity_owner (
  id TEXT PRIMARY KEY NOT NULL,
  state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','suspended','deleted')),
  moderator INTEGER NOT NULL DEFAULT 0 CHECK(moderator IN (0,1))
);

CREATE TABLE IF NOT EXISTS identity_user (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  emailVerified INTEGER NOT NULL CHECK(emailVerified=1),
  name TEXT NOT NULL,
  image TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS identity_session (
  id TEXT PRIMARY KEY NOT NULL,
  userId TEXT NOT NULL REFERENCES identity_user(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  expiresAt TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  ipAddress TEXT,
  userAgent TEXT
);
CREATE INDEX IF NOT EXISTS identity_member_sessions ON identity_session(userId);
CREATE INDEX IF NOT EXISTS identity_expiry ON identity_session(expiresAt);

CREATE TABLE IF NOT EXISTS identity_challenge (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  registration TEXT,
  digest TEXT NOT NULL,
  requestKey TEXT NOT NULL UNIQUE,
  fingerprint TEXT NOT NULL,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'sending' CHECK(status IN ('sending','ready','used','replaced','failed')),
  redemption TEXT,
  sessionId TEXT
);
CREATE INDEX IF NOT EXISTS identity_address ON identity_challenge(email,created);
CREATE INDEX IF NOT EXISTS identity_cleanup ON identity_challenge(expires);

CREATE TABLE IF NOT EXISTS identity_quota (
  client TEXT PRIMARY KEY NOT NULL,
  count INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS identity_rate_expiry ON identity_quota(expires);

CREATE TABLE IF NOT EXISTS identity_renewal (
  sessionId TEXT NOT NULL REFERENCES identity_session(id) ON DELETE CASCADE,
  requestKey TEXT NOT NULL,
  expiresAt TEXT NOT NULL,
  PRIMARY KEY(sessionId,requestKey)
);

CREATE TABLE IF NOT EXISTS identity_audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  ownerId TEXT NOT NULL REFERENCES identity_owner(id),
  event TEXT NOT NULL CHECK(event IN ('registered','login','logout','profile','export','suspended','active','deleted','grant','revoke','renew')),
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TRIGGER IF NOT EXISTS identity_no_edit BEFORE UPDATE ON identity_audit
BEGIN SELECT RAISE(ABORT,'immutable'); END;

CREATE TRIGGER IF NOT EXISTS identity_no_delete BEFORE DELETE ON identity_audit
BEGIN SELECT RAISE(ABORT,'immutable'); END;

CREATE TRIGGER IF NOT EXISTS identity_no_replace BEFORE INSERT ON identity_audit
WHEN EXISTS(SELECT 1 FROM identity_audit WHERE seq=NEW.seq)
BEGIN SELECT RAISE(ABORT,'immutable'); END;

CREATE TRIGGER IF NOT EXISTS identity_enroll AFTER INSERT ON identity_user
BEGIN
  INSERT INTO identity_owner(id) VALUES(NEW.id);
  INSERT INTO identity_audit(ownerId,event) VALUES(NEW.id,'registered');
END;

CREATE TRIGGER IF NOT EXISTS identity_profile AFTER UPDATE OF name ON identity_user
BEGIN INSERT INTO identity_audit(ownerId,event) VALUES(NEW.id,'profile'); END;

CREATE TRIGGER IF NOT EXISTS identity_signin AFTER INSERT ON identity_session
BEGIN INSERT INTO identity_audit(ownerId,event) VALUES(NEW.userId,'login'); END;

CREATE TRIGGER IF NOT EXISTS identity_renew AFTER UPDATE OF expiresAt ON identity_session
BEGIN INSERT INTO identity_audit(ownerId,event) VALUES(NEW.userId,'renew'); END;

CREATE TRIGGER IF NOT EXISTS identity_role AFTER UPDATE OF moderator ON identity_owner
WHEN NEW.moderator<>OLD.moderator
BEGIN
  INSERT INTO identity_audit(ownerId,event) VALUES(NEW.id,CASE NEW.moderator WHEN 1 THEN 'grant' ELSE 'revoke' END);
END;

CREATE TRIGGER IF NOT EXISTS identity_state AFTER UPDATE OF state ON identity_owner
WHEN NEW.state<>OLD.state
BEGIN
  SELECT CASE WHEN OLD.state='deleted' THEN RAISE(ABORT,'retired') END;
  DELETE FROM identity_session WHERE userId=NEW.id AND NEW.state<>'active';
  DELETE FROM identity_challenge WHERE email=(SELECT email FROM identity_user WHERE id=NEW.id);
  INSERT INTO identity_audit(ownerId,event) VALUES(NEW.id,NEW.state);
END;

CREATE TRIGGER IF NOT EXISTS identity_retire AFTER DELETE ON identity_user
BEGIN
  DELETE FROM identity_challenge WHERE email=OLD.email;
  UPDATE identity_owner SET state='deleted',moderator=0 WHERE id=OLD.id;
END;
