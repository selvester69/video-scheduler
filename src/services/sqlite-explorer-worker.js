import Database from "better-sqlite3";

let database;
function respond(message) {
  if (!process.connected) return;
  process.send(message, () => {
    if (process.connected) process.disconnect();
  });
}

process.once("message", (request) => {
  try {
    database = new Database(request.dbPath, { readonly: true, fileMustExist: true });
    database.pragma("query_only = ON");

    const statement = database.prepare(request.sql);
    const columns = (statement.columns() || []).map((column) => column.name);
    const rows = [];
    for (const row of statement.iterate()) {
      rows.push(row);
      if (rows.length > request.maxRows) break;
    }
    respond({ result: { columns, rows, rowCount: rows.length } });
  } catch (error) {
    respond({ error: error.message || "query failed" });
  } finally {
    database?.close();
  }
});
