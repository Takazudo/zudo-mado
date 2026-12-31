CREATE TABLE IF NOT EXISTS gallery_issue(
  owner TEXT PRIMARY KEY NOT NULL REFERENCES identity_owner(id),
  phase TEXT NOT NULL CHECK(phase IN ('N','I'))
);

CREATE TABLE IF NOT EXISTS gallery_reservation(
  name TEXT PRIMARY KEY NOT NULL CHECK(length(name)=32 AND length(CAST(name AS BLOB))=32
    AND substr(name,1,1)='p' AND substr(name,2) NOT GLOB '*[^0-9a-f]*'),
  status TEXT NOT NULL CHECK(status IN ('active','retired'))
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS gallery_binding(
  owner TEXT PRIMARY KEY NOT NULL REFERENCES gallery_issue(owner),
  name TEXT UNIQUE NOT NULL REFERENCES gallery_reservation(name)
);

CREATE TRIGGER IF NOT EXISTS gallery_enroll AFTER INSERT ON identity_owner
WHEN NEW.state='active'
BEGIN
  INSERT INTO gallery_issue VALUES(NEW.id,'N');
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'incomplete enrollment') END;
END;

CREATE TRIGGER IF NOT EXISTS gallery_no_reuse BEFORE INSERT ON gallery_reservation
WHEN EXISTS(SELECT 1 FROM gallery_reservation WHERE name=NEW.name)
BEGIN SELECT RAISE(ABORT,'reserved'); END;

CREATE TRIGGER IF NOT EXISTS gallery_no_release BEFORE DELETE ON gallery_reservation
BEGIN SELECT RAISE(ABORT,'reserved'); END;

CREATE TRIGGER IF NOT EXISTS gallery_retire_only BEFORE UPDATE ON gallery_reservation
WHEN NEW.name<>OLD.name OR OLD.status<>'active' OR NEW.status<>'retired'
 OR NOT EXISTS(SELECT 1 FROM gallery_binding b JOIN identity_owner o ON o.id=b.owner
   WHERE b.name=OLD.name AND o.state='deleted')
BEGIN SELECT RAISE(ABORT,'reserved'); END;

CREATE TRIGGER IF NOT EXISTS gallery_fixed_binding BEFORE UPDATE ON gallery_binding
BEGIN SELECT RAISE(ABORT,'fixed'); END;

CREATE TRIGGER IF NOT EXISTS gallery_fixed_issue BEFORE UPDATE ON gallery_issue
WHEN NEW.owner<>OLD.owner OR OLD.phase<>'N' OR NEW.phase<>'I'
BEGIN SELECT RAISE(ABORT,'issued'); END;

CREATE VIEW IF NOT EXISTS gallery_consistent AS
SELECT i.owner,i.phase,b.name FROM gallery_issue i
LEFT JOIN gallery_binding b ON b.owner=i.owner
LEFT JOIN gallery_reservation r ON r.name=b.name
WHERE (i.phase='N' AND b.owner IS NULL) OR (i.phase='I' AND r.status='active');

CREATE TABLE IF NOT EXISTS gallery_program(
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL REFERENCES gallery_reservation(name),
  license TEXT NOT NULL,
  CHECK(substr(id,1,38)='user/'||name||'/')
);

CREATE TABLE IF NOT EXISTS gallery_version(
  id TEXT NOT NULL REFERENCES gallery_program(id),
  version TEXT NOT NULL,
  digest TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 65536),
  state TEXT NOT NULL CHECK(state IN ('draft','published','withdrawn','removed')),
  PRIMARY KEY(id,version)
);

CREATE TABLE IF NOT EXISTS gallery_source(
  id TEXT NOT NULL, version TEXT NOT NULL, source TEXT NOT NULL,
  PRIMARY KEY(id,version),
  FOREIGN KEY(id,version) REFERENCES gallery_version(id,version) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS gallery_stop(
  scope TEXT NOT NULL, version TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(scope,version)
);

CREATE TRIGGER IF NOT EXISTS gallery_stop_fixed BEFORE UPDATE ON gallery_stop
BEGIN SELECT RAISE(ABORT,'terminal'); END;

CREATE TRIGGER IF NOT EXISTS gallery_stop_final BEFORE DELETE ON gallery_stop
BEGIN SELECT RAISE(ABORT,'terminal'); END;

CREATE TRIGGER IF NOT EXISTS gallery_program_fixed BEFORE UPDATE ON gallery_program
BEGIN SELECT RAISE(ABORT,'immutable'); END;

CREATE TRIGGER IF NOT EXISTS gallery_version_no_replace BEFORE INSERT ON gallery_version
WHEN EXISTS(SELECT 1 FROM gallery_version WHERE id=NEW.id AND version=NEW.version)
BEGIN SELECT RAISE(ABORT,'immutable'); END;

CREATE TRIGGER IF NOT EXISTS gallery_version_fixed BEFORE UPDATE ON gallery_version
WHEN NEW.id<>OLD.id OR NEW.version<>OLD.version OR NEW.digest<>OLD.digest OR NEW.bytes<>OLD.bytes
  OR NOT ((OLD.state='draft' AND NEW.state='published') OR
          (OLD.state='published' AND NEW.state IN ('withdrawn','removed')))
BEGIN SELECT RAISE(ABORT,'immutable'); END;

CREATE TRIGGER IF NOT EXISTS gallery_withdraw AFTER UPDATE ON gallery_version
WHEN NEW.state IN ('withdrawn','removed')
BEGIN
  INSERT INTO gallery_stop VALUES(NEW.id,NEW.version);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'incomplete stop') END;
END;

CREATE VIEW IF NOT EXISTS gallery_visible AS
SELECT v.*,p.name,p.license FROM gallery_version v JOIN gallery_program p USING(id)
WHERE v.state='published' AND NOT EXISTS(
 SELECT 1 FROM gallery_stop s WHERE (s.scope=p.name OR s.scope=p.id)
 AND (s.version='' OR s.version=v.version));

-- Only an independent rights reviewer can provision evidence. No upload or
-- gallery mutation writes this table. Each revision covers one exact surface.
CREATE TABLE IF NOT EXISTS gallery_evidence(
  id TEXT NOT NULL, version TEXT NOT NULL, digest TEXT NOT NULL, license TEXT NOT NULL,
  rights TEXT NOT NULL, decision TEXT NOT NULL, bytes INTEGER NOT NULL, surface TEXT NOT NULL, revision TEXT NOT NULL, terms TEXT NOT NULL, consent TEXT NOT NULL,
  provenance TEXT NOT NULL, assets TEXT NOT NULL, attribution TEXT NOT NULL,
  anonymousSource TEXT NOT NULL, requiredSurface TEXT NOT NULL,
  expires TEXT NOT NULL,
  PRIMARY KEY(id,version,surface),
  FOREIGN KEY(id,version) REFERENCES gallery_version(id,version) ON DELETE CASCADE
);

CREATE VIEW IF NOT EXISTS gallery_eligible AS
SELECT e.* FROM gallery_evidence e JOIN gallery_visible v USING(id,version,digest,license,bytes)
WHERE e.rights='explicit-continuation' AND e.decision='author-opt-in'
 AND length(trim(e.license))>0 AND length(trim(e.terms))>0 AND length(trim(e.consent))>0
 AND length(trim(e.provenance))>0 AND length(trim(e.assets))>0
 AND length(trim(e.attribution))>0 AND length(trim(e.anonymousSource))>0
 AND length(trim(e.revision))>0 AND length(trim(e.surface))>0
 AND julianday(e.expires)>julianday('now');

CREATE TABLE IF NOT EXISTS gallery_frozen(
  id TEXT NOT NULL, version TEXT NOT NULL, surface TEXT NOT NULL, revision TEXT NOT NULL,
  PRIMARY KEY(id,version,surface)
);

CREATE TRIGGER IF NOT EXISTS gallery_no_evidence_replacement BEFORE INSERT ON gallery_evidence
WHEN EXISTS(SELECT 1 FROM gallery_evidence WHERE id=NEW.id AND version=NEW.version AND surface=NEW.surface)
BEGIN SELECT RAISE(ABORT,'revoke before replacement'); END;

CREATE TRIGGER IF NOT EXISTS gallery_frozen_fixed BEFORE UPDATE ON gallery_frozen
BEGIN SELECT RAISE(ABORT,'decision closed'); END;

CREATE TRIGGER IF NOT EXISTS gallery_evidence_fixed BEFORE UPDATE ON gallery_evidence
BEGIN SELECT RAISE(ABORT,'replace with fresh assessment'); END;

CREATE TRIGGER IF NOT EXISTS gallery_revoke AFTER DELETE ON gallery_evidence
BEGIN
  DELETE FROM gallery_frozen WHERE id=OLD.id AND version=OLD.version AND surface=OLD.surface;
END;

CREATE TRIGGER IF NOT EXISTS gallery_freeze_once BEFORE INSERT ON gallery_frozen
WHEN NOT EXISTS(SELECT 1 FROM gallery_program p JOIN gallery_binding b USING(name)
 JOIN identity_owner o ON o.id=b.owner WHERE p.id=NEW.id AND o.state='deleted')
BEGIN SELECT RAISE(ABORT,'decision closed'); END;

CREATE TRIGGER IF NOT EXISTS gallery_unlink AFTER UPDATE OF state ON identity_owner
WHEN OLD.state<>'deleted' AND NEW.state='deleted'
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM gallery_consistent WHERE owner=NEW.id)
    THEN RAISE(ABORT,'inconsistent issuance') END;
  INSERT INTO gallery_frozen
    SELECT e.id,e.version,e.surface,e.revision FROM gallery_eligible e
    JOIN gallery_program p USING(id) JOIN gallery_binding b USING(name)
    WHERE b.owner=NEW.id AND EXISTS(SELECT 1 FROM gallery_eligible k
      WHERE k.id=e.id AND k.version=e.version AND k.surface=e.requiredSurface
        AND k.requiredSurface=k.surface);
  DELETE FROM gallery_evidence WHERE id IN
    (SELECT id FROM gallery_program JOIN gallery_binding USING(name) WHERE owner=NEW.id)
    AND NOT EXISTS(SELECT 1 FROM gallery_frozen f WHERE f.id=gallery_evidence.id
      AND f.version=gallery_evidence.version AND f.surface=gallery_evidence.surface);
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM gallery_evidence e JOIN gallery_program p USING(id)
    JOIN gallery_binding b USING(name) WHERE b.owner=NEW.id
      AND NOT EXISTS(SELECT 1 FROM gallery_frozen f WHERE f.id=e.id
        AND f.version=e.version AND f.surface=e.surface AND f.revision=e.revision))
    THEN RAISE(ABORT,'incomplete evidence deletion') END;
  DELETE FROM gallery_source WHERE id IN
    (SELECT id FROM gallery_program JOIN gallery_binding USING(name) WHERE owner=NEW.id);
  DELETE FROM gallery_version WHERE state='draft' AND id IN
    (SELECT id FROM gallery_program JOIN gallery_binding USING(name) WHERE owner=NEW.id);
  DELETE FROM gallery_program WHERE name IN (SELECT name FROM gallery_binding WHERE owner=NEW.id)
    AND NOT EXISTS(SELECT 1 FROM gallery_version v WHERE v.id=gallery_program.id);
  SELECT CASE WHEN EXISTS(SELECT 1 FROM gallery_program p JOIN gallery_binding b USING(name)
    LEFT JOIN gallery_version v USING(id) LEFT JOIN gallery_source s USING(id,version)
    WHERE b.owner=NEW.id AND (v.state IS NULL OR v.state='draft' OR s.source IS NOT NULL))
    OR EXISTS(SELECT 1 FROM gallery_receipt WHERE owner=NEW.id)
    THEN RAISE(ABORT,'private rows remain') END;
  UPDATE gallery_reservation SET status='retired' WHERE name IN
    (SELECT name FROM gallery_binding WHERE owner=NEW.id);
  SELECT CASE WHEN changes()<>(SELECT phase='I' FROM gallery_issue WHERE owner=NEW.id)
    THEN RAISE(ABORT,'incomplete retirement') END;
  DELETE FROM gallery_binding WHERE owner=NEW.id;
  DELETE FROM gallery_issue WHERE owner=NEW.id;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM gallery_issue WHERE owner=NEW.id)
    OR EXISTS(SELECT 1 FROM gallery_binding WHERE owner=NEW.id)
    THEN RAISE(ABORT,'incomplete unlink') END;
END;

CREATE TABLE IF NOT EXISTS gallery_receipt(
  owner TEXT NOT NULL REFERENCES identity_user(id) ON DELETE CASCADE,
  operation TEXT NOT NULL, resource TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL,
  name TEXT NOT NULL, id TEXT NOT NULL, license TEXT NOT NULL,
  version TEXT, digest TEXT, bytes INTEGER, source TEXT,
  PRIMARY KEY(owner,operation,resource,key)
);

CREATE TRIGGER IF NOT EXISTS gallery_create AFTER INSERT ON gallery_receipt
WHEN NEW.operation='create'
BEGIN
  INSERT INTO gallery_reservation SELECT NEW.name,'active'
    FROM gallery_issue WHERE owner=NEW.owner AND phase='N';
  INSERT INTO gallery_binding SELECT NEW.owner,NEW.name
    FROM gallery_issue WHERE owner=NEW.owner AND phase='N';
  UPDATE gallery_issue SET phase='I' WHERE owner=NEW.owner AND phase='N';
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM gallery_consistent
    WHERE owner=NEW.owner AND name=NEW.name) THEN RAISE(ABORT,'binding failed') END;
  INSERT INTO gallery_program VALUES(NEW.id,NEW.name,NEW.license);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'incomplete program') END;
END;

CREATE TRIGGER IF NOT EXISTS gallery_upload AFTER INSERT ON gallery_receipt
WHEN NEW.operation='upload'
BEGIN
  INSERT INTO gallery_version VALUES(NEW.id,NEW.version,NEW.digest,NEW.bytes,'draft');
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'incomplete version') END;
  INSERT INTO gallery_source VALUES(NEW.id,NEW.version,NEW.source);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'incomplete source') END;
  UPDATE gallery_receipt SET source=NULL WHERE owner=NEW.owner AND operation=NEW.operation
    AND resource=NEW.resource AND key=NEW.key;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'incomplete receipt cleanup') END;
END;

CREATE TRIGGER IF NOT EXISTS gallery_change AFTER INSERT ON gallery_receipt
WHEN NEW.operation IN ('publish','withdraw')
BEGIN
  UPDATE gallery_version SET state=CASE NEW.operation WHEN 'publish' THEN 'published' ELSE 'withdrawn' END
    WHERE id=NEW.id AND version=NEW.version AND digest=NEW.digest
    AND state=CASE NEW.operation WHEN 'publish' THEN 'draft' ELSE 'published' END;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'stale version') END;
END;
