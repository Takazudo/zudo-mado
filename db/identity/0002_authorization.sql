CREATE TABLE IF NOT EXISTS identity_subject (
  ownerId TEXT PRIMARY KEY NOT NULL REFERENCES identity_user(id) ON DELETE CASCADE,
  subject TEXT UNIQUE NOT NULL DEFAULT (
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' ||
      substr(hex(randomblob(2)),2) || '-' || substr('89ab',(random() & 3)+1,1) ||
      substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))
  ) CHECK(subject<>ownerId)
);

CREATE TABLE IF NOT EXISTS identity_generation (
  sessionId TEXT PRIMARY KEY NOT NULL REFERENCES identity_session(id) ON DELETE CASCADE,
  epoch TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))),
  generation INTEGER NOT NULL DEFAULT 0 CHECK(typeof(generation)='integer' AND generation>=0)
);

CREATE TRIGGER IF NOT EXISTS identity_subject_guard BEFORE INSERT ON identity_subject
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM identity_owner WHERE id=NEW.subject)
    OR EXISTS(SELECT 1 FROM identity_subject WHERE ownerId=NEW.ownerId OR subject=NEW.subject)
    THEN RAISE(ABORT,'subject collision') END;
END;

CREATE TRIGGER IF NOT EXISTS identity_subject_fixed BEFORE UPDATE ON identity_subject
BEGIN SELECT RAISE(ABORT,'fixed subject'); END;

CREATE TRIGGER IF NOT EXISTS identity_subject_create AFTER INSERT ON identity_user
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM identity_subject WHERE subject=NEW.id)
    THEN RAISE(ABORT,'owner collision') END;
  INSERT INTO identity_subject(ownerId) VALUES(NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS identity_generation_create AFTER INSERT ON identity_session
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM identity_subject WHERE ownerId=NEW.userId)
    THEN RAISE(ABORT,'missing subject') END;
  INSERT INTO identity_generation(sessionId) VALUES(NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS identity_generation_advance AFTER UPDATE OF expiresAt,token ON identity_session
BEGIN
  UPDATE identity_generation SET generation=generation+1 WHERE sessionId=NEW.id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'missing generation') END;
END;

CREATE TABLE IF NOT EXISTS identity_cutover (
  version INTEGER PRIMARY KEY CHECK(version=2)
);

CREATE TRIGGER IF NOT EXISTS identity_backfill AFTER INSERT ON identity_cutover
BEGIN
  INSERT INTO identity_subject(ownerId) SELECT id FROM identity_user;
  INSERT INTO identity_generation(sessionId) SELECT id FROM identity_session;
END;

INSERT INTO identity_cutover(version) VALUES(2) ON CONFLICT(version) DO NOTHING;

CREATE TRIGGER IF NOT EXISTS identity_validate_cutover BEFORE UPDATE ON identity_cutover
BEGIN
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM identity_user u LEFT JOIN identity_subject a ON a.ownerId=u.id
    LEFT JOIN identity_owner o ON o.id=u.id
    WHERE a.subject IS NULL OR o.state IS NULL OR o.state='deleted'
  ) OR EXISTS(
    SELECT 1 FROM identity_owner o LEFT JOIN identity_user u ON u.id=o.id
    WHERE o.state<>'deleted' AND u.id IS NULL
  ) OR EXISTS(
    SELECT 1 FROM identity_session s LEFT JOIN identity_generation g ON g.sessionId=s.id
    WHERE g.epoch IS NULL
  ) THEN RAISE(ABORT,'incomplete identity migration') END;
END;

UPDATE identity_cutover SET version=2 WHERE version=2;

CREATE TRIGGER IF NOT EXISTS identity_clear_challenges BEFORE DELETE ON identity_user
BEGIN
  -- Check while OLD.email and the target session IDs are still available.
  DELETE FROM identity_challenge WHERE email=OLD.email COLLATE NOCASE;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM identity_challenge WHERE email=OLD.email COLLATE NOCASE
      OR sessionId IN (SELECT id FROM identity_session WHERE userId=OLD.id)
  ) THEN RAISE(ABORT,'incomplete challenge deletion') END;
END;

CREATE TABLE IF NOT EXISTS identity_verify_result (
  challengeId TEXT PRIMARY KEY NOT NULL REFERENCES identity_challenge(id) ON DELETE CASCADE,
  sessionId TEXT NOT NULL UNIQUE REFERENCES identity_session(id) ON DELETE CASCADE,
  displayName TEXT NOT NULL,
  moderator INTEGER NOT NULL,
  expiresAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS identity_renew_result (
  sessionId TEXT NOT NULL,
  requestKey TEXT NOT NULL,
  displayName TEXT NOT NULL,
  moderator INTEGER NOT NULL,
  PRIMARY KEY(sessionId,requestKey),
  FOREIGN KEY(sessionId,requestKey) REFERENCES identity_renewal(sessionId,requestKey) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS identity_challenge_session ON identity_challenge(sessionId);

CREATE TRIGGER IF NOT EXISTS identity_capture_verify AFTER INSERT ON identity_session
WHEN EXISTS(SELECT 1 FROM identity_challenge WHERE sessionId=NEW.id)
BEGIN
  INSERT INTO identity_verify_result(challengeId,sessionId,displayName,moderator,expiresAt)
    SELECT c.id,NEW.id,u.name,o.moderator,NEW.expiresAt FROM identity_challenge c
    JOIN identity_user u ON u.id=NEW.userId AND u.email=c.email
    JOIN identity_owner o ON o.id=u.id WHERE c.sessionId=NEW.id AND c.status='used';
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'missing verification result') END;
END;

CREATE TRIGGER IF NOT EXISTS identity_capture_renew AFTER INSERT ON identity_renewal
BEGIN
  INSERT INTO identity_renew_result(sessionId,requestKey,displayName,moderator)
    SELECT NEW.sessionId,NEW.requestKey,u.name,o.moderator FROM identity_session s
    JOIN identity_user u ON u.id=s.userId
    JOIN identity_owner o ON o.id=u.id WHERE s.id=NEW.sessionId;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'missing renewal result') END;
END;

-- A new receipt must change exactly its own session. A key conflict inserts
-- nothing, so a replay cannot extend expiry, advance generation or log again.
CREATE TRIGGER IF NOT EXISTS identity_apply_renewal AFTER INSERT ON identity_renewal
BEGIN
  UPDATE identity_session
    SET expiresAt=NEW.expiresAt, updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE id=NEW.sessionId;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'incomplete session renewal') END;
END;
