import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

const migration = (name: string) =>
  readFileSync(
    new URL("../migrations/" + name + ".sql", import.meta.url),
    "utf8",
  );
test("historical review counts migrate from surviving results and stay unknown after erasure", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE hosted_review(id TEXT PRIMARY KEY,state TEXT,findings_json TEXT);
      INSERT INTO hosted_review VALUES ('zero','completed','[]'),('one','completed','[{"summary":"fixture"}]'),
      ('erased','completed',NULL),('malformed','completed','invalid JSON'),('failed','failed',NULL);`);
    db.exec(migration("0024_review_history"));
    const counts = db.prepare("SELECT id,finding_count FROM hosted_review").all();
    assert.deepEqual(Object.fromEntries(counts.map(row=>[row.id,row.finding_count])),
      {zero:0,one:1,erased:null,malformed:null,failed:null});
  } finally { db.close(); }
});
test("paired navigation coverage starts unknown on historical receipts and remains internally consistent", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE hosted_review(id TEXT PRIMARY KEY); INSERT INTO hosted_review VALUES ('legacy')");
    db.exec(migration("0027_navigation_review_coverage"));
    const read = () => db.prepare("SELECT navigation_assessed,navigation_total FROM hosted_review").get();
    assert.deepEqual({...read()}, {navigation_assessed:null,navigation_total:null});
    const update = db.prepare("UPDATE hosted_review SET navigation_assessed=?,navigation_total=?");
    for (const [assessed,total] of [[1,null],[null,1],[2,1],[0,1],[1.5,2]])
      assert.throws(() => update.run(assessed,total), /CHECK constraint failed/);
    update.run(1,2);
    assert.deepEqual({...read()}, {navigation_assessed:1,navigation_total:2});
  } finally { db.close(); }
});
for (const variant of ["before-source-opt-in", "after-source-opt-in"]) {
  test("export migration preserves jobs from " + variant, () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(migration("0001_hosted"));
      if (variant === "after-source-opt-in")
        db.exec(migration("0003_operations"));
      db.exec(
        "INSERT INTO workspace(id,display_name) VALUES('w','Synthetic'); INSERT INTO data_job(id,workspace_id,kind,actor_id,request_key,created_at) VALUES('j','w','export','owner','request','fixture');",
      );
      if (variant === "after-source-opt-in")
        db.exec("UPDATE data_job SET include_source=1");
      db.exec(migration("0010_export_options"));
      const row = db.prepare("SELECT * FROM data_job WHERE id='j'").get();
      assert.equal(row?.request_key, "request");
      assert.equal(row?.status, "queued");
      assert.equal(
        row?.include_source,
        variant === "after-source-opt-in" ? 1 : 0,
      );
      db.exec("PRAGMA foreign_keys=ON; DELETE FROM workspace WHERE id='w'");
      assert.equal(db.prepare("SELECT count(*) n FROM data_job").get()?.n, 0);
    } finally {
      db.close();
    }
  });
}

test("review preferences migrate existing keys only into their proven repository generation", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const directory = new URL("../migrations/", import.meta.url);
    for (const file of readdirSync(directory).filter(name => name.endsWith(".sql") && name < "0023").sort())
      db.exec(readFileSync(new URL(file, directory), "utf8"));
    db.exec(`
      INSERT INTO workspace(id, display_name) VALUES('w','Fixture');
      INSERT INTO installation VALUES('i','w','1','fixture','active');
      INSERT INTO repository(id,workspace_id,installation_id,github_repo_id,full_name,visibility,default_branch,state,generation,revoked_at)
        VALUES('current','w','i','1','fixture/a','private','main','active',0,NULL),
          ('old','w','i','2','fixture/b','private','main','preview',2,100000),
          ('renewed','w','i','3','fixture/c','private','main','active',1,100000),
          ('revoked','w','i','4','fixture/d','private','main','revoked',1,100000);
      INSERT INTO reader_credential(id,workspace_id,repository_id,provider,label,envelope)
        SELECT id,'w',id,'openai','Fixture key','synthetic' FROM repository;
      INSERT INTO audit VALUES('1','w',NULL,'reader_credential.saved','old','1970-01-01T00:00:10Z'),
        ('2','w',NULL,'reader_credential.saved','renewed','1970-01-01T00:02:00Z');
    `);
    db.exec(migration("0023_repository_review_defaults"));
    const keys = db.prepare("SELECT id,generation FROM reader_credential ORDER BY id").all();
    assert.deepEqual(keys.map(k => [k.id, k.generation]), [
      ["current",0], ["old",-1], ["renewed",1], ["revoked",-1],
    ]);
  } finally {
    db.close();
  }
});

test("existing reader and deterministic proposals keep their identities when reviews share a passage",()=>{
  const db=new DatabaseSync(":memory:");
  try {
    const directory=new URL("../migrations/",import.meta.url);
    for (const file of readdirSync(directory).filter(name=>name.endsWith(".sql") && name<"0026").sort())
      db.exec(readFileSync(new URL(file,directory),"utf8"));
    db.exec(`INSERT INTO user(id,name,email,createdAt,updatedAt) VALUES('u','Fixture','u@example.test',0,0);
      INSERT INTO workspace(id,display_name) VALUES('w','Fixture');
      INSERT INTO installation VALUES('i','w','1','fixture','active');
      INSERT INTO repository(id,workspace_id,installation_id,github_repo_id,full_name,visibility,default_branch)
        VALUES('repo','w','i','1','fixture/repo','private','main');
      INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,created_at)
        VALUES('run','w','repo','u','request','hash','2026-01-01T00:00:00.000Z');`);
    const insert = db.prepare(`INSERT INTO proposal(id,workspace_id,repository_id,run_id,engine_id,hosted_review_id,proposal_digest,
      expected_head_sha,policy_digest,summary,finding_ids,status) VALUES(?,'w','repo','run',?,?,?,'head','policy','patch','[]',?)`);
    insert.run("existing-check","deterministic",null,"check-digest","validated");
    insert.run("existing-reader","passage","review-a","first-digest","open");
    db.exec(migration("0026_review_proposal_identity"));
    insert.run("other-reader","passage","review-b","second-digest","validated");
    assert.throws(()=>insert.run("duplicate","passage","review-a","duplicate-digest","validated"),/UNIQUE constraint/);
    assert.throws(()=>insert.run("duplicate-check","deterministic",null,"duplicate-check-digest","validated"),/UNIQUE constraint/);
    assert.throws(()=>db.exec("UPDATE proposal SET status='publishing' WHERE id='other-reader'"),/UNIQUE constraint/);
    assert.deepEqual(db.prepare("SELECT id,proposal_digest,status FROM proposal ORDER BY id").all()
      .map(r=>[r.id,r.proposal_digest,r.status]),[["existing-check","check-digest","validated"],
        ["existing-reader","first-digest","open"],["other-reader","second-digest","validated"]]);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
  } finally {db.close();}
});

test("selected page filenames erase when a previous Worker expires the receipt", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE hosted_review(id TEXT PRIMARY KEY, state TEXT, findings_json TEXT)");
    db.exec("INSERT INTO hosted_review VALUES ('old','completed','[]')");
    db.exec(migration("0028_review_page_scope"));
    const fields = () => db.prepare("SELECT page_path,page_patch_allowed FROM hosted_review").get();
    assert.deepEqual({...fields()}, {page_path:null,page_patch_allowed:null});
    db.exec("UPDATE hosted_review SET page_path='docs/first-project.md',page_patch_allowed=0");
    db.exec("UPDATE hosted_review SET findings_json=NULL");
    assert.deepEqual({...fields()}, {page_path:null,page_patch_allowed:null});
  } finally { db.close(); }
});
