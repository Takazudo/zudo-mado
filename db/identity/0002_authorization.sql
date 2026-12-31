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
