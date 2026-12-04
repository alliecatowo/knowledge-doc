import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const migration = (name: string) =>
  readFileSync(
    new URL("../migrations/" + name + ".sql", import.meta.url),
    "utf8",
  );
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
