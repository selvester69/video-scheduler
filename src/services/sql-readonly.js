const READ_KEYWORDS = new Set(["SELECT", "WITH", "SHOW", "EXPLAIN", "VALUES", "PRAGMA"]);
const BLOCKED_KEYWORDS = new Set([
  "INSERT", "UPDATE", "DELETE", "MERGE", "UPSERT", "REPLACE",
  "CREATE", "ALTER", "DROP", "TRUNCATE", "GRANT", "REVOKE",
  "VACUUM", "ATTACH", "DETACH", "BEGIN", "COMMIT", "ROLLBACK",
  "SAVEPOINT", "RELEASE", "SET", "RESET", "COPY", "CALL", "DO",
  "EXECUTE", "PREPARE", "DEALLOCATE", "LOCK",
]);
const SENSITIVE_IDENTIFIERS = new Set([
  "password", "password_hash", "access_token", "refresh_token",
  "google_client_secret", "client_secret", "secret", "api_key",
  "session_uri", "upload_session_uri", "container_id",
]);

function readQuoted(sql, start, quote, escapeQuote = quote) {
  let value = "";
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === escapeQuote && sql[i + 1] === escapeQuote) {
      value += escapeQuote;
      i += 2;
      continue;
    }
    if (sql[i] === quote) return { value, end: i + 1 };
    value += sql[i];
    i++;
  }
  return { value, end: sql.length };
}

/**
 * Lex just enough SQL to identify the statement type and reject write tokens.
 * String literals and comments are skipped; quoted identifiers are still
 * checked so quoting cannot bypass the deny list.
 */
export function inspectReadOnlySql(sql) {
  if (typeof sql !== "string") return { error: "sql must be a string" };
  if (Buffer.byteLength(sql, "utf8") > 20_000) return { error: "query exceeds the 20 KB limit" };
  const source = sql.trim();
  if (!source) return { error: "query is empty" };

  const tokens = [];
  let semicolonSeen = false;
  let semicolonIndex = -1;
  let codeAfterSemicolon = false;

  for (let i = 0; i < source.length;) {
    const ch = source[i];
    if (/\s/.test(ch)) { i++; continue; }

    if (ch === "-" && source[i + 1] === "-") {
      i += 2;
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) return { error: "unterminated SQL comment" };
      i = end + 2;
      continue;
    }
    if (ch === "'") {
      if (semicolonSeen) codeAfterSemicolon = true;
      i = readQuoted(source, i, "'").end;
      continue;
    }
    if (ch === '"') {
      const quoted = readQuoted(source, i, '"');
      if (semicolonSeen) codeAfterSemicolon = true;
      tokens.push(quoted.value.toUpperCase());
      i = quoted.end;
      continue;
    }
    if (ch === "`") {
      const quoted = readQuoted(source, i, "`");
      if (semicolonSeen) codeAfterSemicolon = true;
      tokens.push(quoted.value.toUpperCase());
      i = quoted.end;
      continue;
    }
    if (ch === "[") {
      const end = source.indexOf("]", i + 1);
      if (semicolonSeen) codeAfterSemicolon = true;
      tokens.push(source.slice(i + 1, end < 0 ? source.length : end).toUpperCase());
      i = end < 0 ? source.length : end + 1;
      continue;
    }
    if (ch === ";") {
      if (semicolonSeen) return { error: "multiple statements are not allowed (read-only, single query)" };
      semicolonSeen = true;
      semicolonIndex = i;
      i++;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const match = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(source.slice(i))[0];
      if (semicolonSeen) codeAfterSemicolon = true;
      tokens.push(match.toUpperCase());
      i += match.length;
      continue;
    }
    if (semicolonSeen) codeAfterSemicolon = true;
    i++;
  }

  if (codeAfterSemicolon) {
    return { error: "multiple statements are not allowed (read-only, single query)" };
  }
  if (!tokens.length) return { error: "could not parse query" };

  const first = tokens[0];
  if (!READ_KEYWORDS.has(first)) return { error: `only read-only queries are allowed (got "${first}")` };
  const blocked = tokens.find((token) => BLOCKED_KEYWORDS.has(token));
  if (blocked) return { error: `write or transaction keyword "${blocked}" is not allowed` };
  const sensitive = tokens.find((token) => SENSITIVE_IDENTIFIERS.has(token.toLowerCase()));
  if (sensitive) return { error: `sensitive column "${sensitive.toLowerCase()}" cannot be queried` };

  return { statementType: first, sql: semicolonSeen ? source.slice(0, semicolonIndex).trim() : source };
}

const SENSITIVE_COLUMN = /(?:^|_)(?:password(?:_hash)?|access_token|refresh_token|client_secret|secret|api_key|session_uri|upload_session_uri|container_id)(?:$|_)/i;

export function maskSensitiveColumns(result) {
  const sensitive = new Set((result.columns || []).filter((column) => SENSITIVE_COLUMN.test(column)));
  if (!sensitive.size) return result;
  return {
    ...result,
    rows: (result.rows || []).map((row) => {
      const masked = { ...row };
      for (const column of Object.keys(masked)) {
        if (sensitive.has(column)) masked[column] = "[REDACTED]";
      }
      return masked;
    }),
  };
}
