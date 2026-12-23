import { describe, expect, it } from "vitest";
import { addFilter, columnValues, composeFilter, shortValue, type ValueFilter } from "./valueFilter";
import { compareResults, fileBase, isPlainRead, nextRowLimit, statementSource } from "./resultNames";
import { closestName, readQueryError } from "./queryErrors";
import { beginStatement, canHoldForReview, countStatement } from "./affectedRows";
import { groupHistory, historyDate } from "./historyGroups";
import { readConnectionFailure, type FailureContext } from "./connectionFailure";
import { addressOf, isAddress, parseAddress } from "./connectionUrl";
import type { DbQueryHistoryEntry, DbStatementResult } from "../../types/database";

const filter = (patch: Partial<ValueFilter>): ValueFilter => ({ column: "estado", type: "text", op: "eq", value: "pagado", ...patch });

describe("value filters", () => {
  it("joins the chips to what is typed, in the engine's own quotes", () => {
    expect(composeFilter("", [filter({})], "postgres")).toBe(`"estado" = 'pagado'`);
    expect(composeFilter("total > 10 -- caros", [filter({})], "postgres")).toBe(`(total > 10 -- caros\n) AND "estado" = 'pagado'`);
    expect(composeFilter("", [filter({ value: "O'Hara\\" })], "mysql")).toBe("`estado` = 'O''Hara\\\\'");
    expect(composeFilter("", [filter({ column: "a]b" })], "sqlserver")).toBe(`[a]]b] = 'pagado'`);
    expect(composeFilter("a or b", [], "postgres")).toBe("a or b");
  });
  it("writes a number bare only when the column and the value are both numbers", () => {
    expect(composeFilter("", [filter({ column: "total", type: "numeric", op: "gt", value: "12.50" })], "postgres")).toBe(`"total" > 12.50`);
    expect(composeFilter("", [filter({ type: "int4", value: "1; drop table x" })], "postgres")).toBe(`"estado" = '1; drop table x'`);
    expect(composeFilter("", [filter({ type: "interval", value: "1" })], "postgres")).toBe(`"estado" = '1'`);
  });
  it("keeps NULL apart from a value", () => {
    expect(composeFilter("", [filter({ value: null })], "postgres")).toBe(`"estado" IS NULL`);
    expect(composeFilter("", [filter({ op: "ne", value: null })], "postgres")).toBe(`"estado" IS NOT NULL`);
    expect(composeFilter("", [filter({ op: "ne" })], "postgres")).toBe(`("estado" <> 'pagado' OR "estado" IS NULL)`);
  });
  it("writes a document for MongoDB", () => {
    expect(composeFilter("", [filter({ column: "_id", type: "objectId", value: "a1" })], "mongodb")).toBe(`{ "_id": ObjectId("a1") }`);
    expect(composeFilter("{ a: 1 }", [filter({ op: "ne" })], "mongodb")).toBe(`{ "$and": [{ a: 1 }, { "estado": { "$ne": "pagado" } }] }`);
  });
  it("replaces the chip of the same column and test, and counts the page's values", () => {
    expect(addFilter([filter({})], filter({ value: "anulado" }))).toHaveLength(1);
    expect(addFilter([filter({})], filter({ op: "ne" }))).toHaveLength(2);
    const { values, more } = columnValues([["a"], ["b"], ["a"], [null]], 0, 2);
    expect(values[0]).toEqual({ value: "a", count: 2 });
    expect(more).toBe(true);
    expect(shortValue(null)).toBe("NULL");
    expect(shortValue("")).toBe('""');
  });
});

const result = (patch: Partial<DbStatementResult>): DbStatementResult => ({
  statement: "select 1", columns: [{ name: "a", type_name: "" }], rows: [["1"]], documents: [], rows_affected: null, duration_ms: 1, truncated: false, messages: [], error: null, ...patch,
});

describe("result names", () => {
  it("names a result after its relation", () => {
    expect(statementSource("select * from public.pedidos p join x on 1=1")).toBe("pedidos");
    expect(statementSource('select 1 from "Mis ""cosas""" where 1=1')).toBe('Mis "cosas"');
    expect(statementSource("select 'from nada' as t from [dbo].[Ventas Año]")).toBe("Ventas Año");
    expect(statementSource("update pedidos set a = 1")).toBe("pedidos");
    expect(statementSource("create table if not exists copia (id int)")).toBe("copia");
    expect(statementSource("select * from (select * from interno) q")).toBe("interno");
    expect(statementSource("db.articulos.find({})")).toBe("articulos");
    expect(statementSource('db.getCollection("mis-notas").find({})')).toBe("mis-notas");
    expect(statementSource("select 1")).toBeNull();
  });
  it("makes a file name both systems take", () => {
    expect(fileBase("a/b:c", "x")).toBe("a_b_c");
    expect(fileBase("con", "resultado")).toBe("resultado");
    expect(fileBase(null, "resultado")).toBe("resultado");
  });
  it("says how a repeated statement differs", () => {
    expect(compareResults(result({}), result({}))).toEqual({ kind: "same" });
    expect(compareResults(result({}), result({ rows: [["2"]] }))).toEqual({ kind: "values", rows: 1 });
    expect(compareResults(result({}), result({ rows: [] }))).toEqual({ kind: "rows", before: 1, after: 0 });
    expect(compareResults(result({}), result({ statement: "select 2" }))).toBeNull();
    expect(compareResults(result({ error: "x" }), result({}))).toBeNull();
  });
  it("asks for more rows only by repeating a read", () => {
    expect(nextRowLimit(500, 500)).toBe(600);
    expect(nextRowLimit(0, 10)).toBe(0);
    expect(isPlainRead("-- hola\nselect * from t", "sql")).toBe(true);
    expect(isPlainRead("with d as (delete from t returning *) select * from d", "sql")).toBe(false);
    expect(isPlainRead("insert into t select * from u", "sql")).toBe(false);
    expect(isPlainRead("db.t.aggregate([{ $out: 'x' }])", "javascript")).toBe(false);
  });
});

describe("query errors", () => {
  const sql = "select id,\n  p.totl\nfrom pedidos p";
  it.each([
    ["db error: ERROR: column p.totl does not exist (at Original(14))"],
    ["Unknown column 'p.totl' in 'field list'"],
    ["Invalid column name 'totl'. (line 2)"],
    ["no such column: p.totl"],
    ['ORA-00904: "P"."TOTL": invalid identifier'],
  ])("finds the column in «%s»", (message) => {
    const read = readQueryError(sql, message);
    expect(read?.kind).toBe("column");
    expect(read?.word?.toLowerCase()).toBe("totl");
    expect(read?.line).toBe(2);
    expect(sql.slice(read!.offset!, read!.offset! + 4)).toBe("totl");
  });
  it("tells a table, a syntax error and a permission apart", () => {
    expect(readQueryError("select * from pedido", 'relation "pedido" does not exist')).toMatchObject({ kind: "table", word: "pedido", line: 1 });
    expect(readQueryError("select * from s.pedido", "Table 's.pedido' doesn't exist")).toMatchObject({ kind: "table", word: "pedido" });
    expect(readQueryError("selec 1", 'near "selec": syntax error')).toMatchObject({ kind: "syntax", word: "selec" });
    expect(readQueryError("select 1", "permission denied for table t")?.kind).toBe("permission");
    expect(readQueryError("select 1", "algo raro")).toBeNull();
  });
  it("suggests a near name and nothing that is merely another one", () => {
    expect(closestName("totl", ["id", "total", "estado"])).toBe("total");
    expect(closestName("esatdo", ["id", "total", "estado"])).toBe("estado");
    expect(closestName("nombre", ["id", "total"])).toBeNull();
    expect(closestName("id", ["ip", "nombre"])).toBe("ip");
  });
});

describe("rows a write would touch", () => {
  it("counts with the statement's own condition", () => {
    expect(countStatement("UPDATE pedidos SET a = (SELECT 1 FROM x WHERE y = 1) WHERE id = 5;")).toBe("SELECT COUNT(*) FROM pedidos WHERE id = 5");
    expect(countStatement("delete from only \"p\" where nota = 'using; limit'")).toBe("SELECT COUNT(*) FROM \"p\" where nota = 'using; limit'");
    expect(countStatement("delete from t")).toBe("SELECT COUNT(*) FROM t");
  });
  it.each([
    "UPDATE a SET x = b.x FROM b WHERE a.id = b.id",
    "DELETE FROM a USING b WHERE a.id = b.id",
    "DELETE FROM a WHERE x = 1 LIMIT 5",
    "UPDATE a JOIN b ON a.id = b.id SET a.x = 1",
    "UPDATE a, b SET a.x = 1",
    "UPDATE TOP (5) a SET x = 1",
    "WITH d AS (SELECT 1) DELETE FROM a",
    "INSERT INTO a VALUES (1)",
    "DELETE FROM a; DELETE FROM b",
  ])("does not guess for «%s»", (sql) => expect(countStatement(sql)).toBeNull());
  it("offers to hold only what a rollback undoes", () => {
    expect(canHoldForReview("update t set a = 1; delete from u")).toBe(true);
    expect(canHoldForReview("drop table t")).toBe(false);
    expect(canHoldForReview("update t set a = 1; commit")).toBe(false);
    expect(beginStatement("oracle")).toBeNull();
  });
});

describe("history", () => {
  const entry = (id: string, statement: string, patch: Partial<DbQueryHistoryEntry> = {}): DbQueryHistoryEntry => ({
    id, workspace_id: "w", connection_id: "c", connection_name: "Tienda", statement, database_name: "", duration_ms: 1, row_count: 1, error: "", ran_at: "2026-12-20T15:00:00Z", ...patch,
  });
  it("groups by day and folds repeats, keeping a failure apart", () => {
    const days = groupHistory([entry("1", "a"), entry("2", "a "), entry("3", "a", { error: "x" }), entry("4", "a", { ran_at: "2026-12-10T15:00:00Z" })]);
    expect(days).toHaveLength(2);
    expect(days[0].lines.map((line) => line.ids)).toEqual([["1", "2"], ["3"]]);
  });
  it("filters by errors, connection and text", () => {
    const all = [entry("1", "a"), entry("2", "b", { error: "x" }), entry("3", "b", { connection_id: "d" })];
    expect(groupHistory(all, { filter: "errors" })[0].lines).toHaveLength(1);
    expect(groupHistory(all, { connectionId: "d" })[0].lines[0].entry.id).toBe("3");
    expect(groupHistory(all, { query: "zzz" })).toEqual([]);
  });
  it("reads SQLite's timestamps as UTC", () => {
    expect(historyDate("2026-12-20 15:00:00")?.toISOString()).toBe("2026-12-20T15:00:00.000Z");
    expect(historyDate("")).toBeNull();
  });
});

describe("connection failures", () => {
  const context = (patch: Partial<FailureContext> = {}, config: Partial<FailureContext["config"]> = {}): FailureContext => ({
    config: { host: "db", port: 0, user: "app", database: "tienda", ssl: "disable", ssh_enabled: false, auth_method: "password", ...config },
    defaultPort: 5432, urlMode: false, file: false, hasPassword: true, hasSsl: true, ...patch,
  });
  it("offers the engine's port only when another was typed", () => {
    const refused = "Connecting — nothing is accepting connections on db:5433.";
    expect(readConnectionFailure(refused, context({}, { port: 5433 })).fix).toEqual({ kind: "port", port: 5432 });
    expect(readConnectionFailure(refused, context()).fix).toEqual({ kind: "goto", field: "port" });
    expect(readConnectionFailure(refused, context({ urlMode: true }, { port: 5433 })).fix).toBeNull();
  });
  it("turns SSL on when the server asks for it", () => {
    expect(readConnectionFailure('no pg_hba.conf entry for host "1.2.3.4", SSL off', context())).toMatchObject({ reason: "tlsRequired", fix: { kind: "ssl", ssl: "require" } });
  });
  it("tells a missing password from a wrong one, and a database from a login", () => {
    const denied = 'password authentication failed for user "app"';
    expect(readConnectionFailure(denied, context({ hasPassword: false }))).toMatchObject({ stage: "login", reason: "passwordMissing" });
    expect(readConnectionFailure(denied, context())).toMatchObject({ stage: "login", reason: "passwordWrong" });
    expect(readConnectionFailure('database "tiend" does not exist', context())).toMatchObject({ stage: "database", reason: "database" });
    expect(readConnectionFailure("Unknown database 'x'", context())).toMatchObject({ stage: "database" });
  });
  it("does not pretend to know the rest", () => {
    expect(readConnectionFailure("algo raro", context())).toEqual({ stage: null, reason: "other", fix: null });
  });
});

describe("a pasted address", () => {
  it("fills the fields and hands the password over apart", () => {
    expect(parseAddress("postgresql://ana:s%40l@db.ejemplo.test:5433/tienda?sslmode=require", "postgres")).toEqual({
      driverId: "postgresql", kind: "postgres", password: "s@l",
      patch: { host: "db.ejemplo.test", port: 5433, user: "ana", database: "tienda", ssl: "require" },
    });
    expect(parseAddress("postgres+asyncpg://a@h/d", "supabase")?.kind).toBe("supabase");
    expect(parseAddress("mysql://h/d", "postgres")).toMatchObject({ driverId: "mysql", kind: "mysql" });
    expect(parseAddress("jdbc:sqlserver://h:1433;databaseName=ventas;user=sa;password=x;encrypt=true", "sqlserver")).toMatchObject({
      password: "x", patch: { host: "h", port: 1433, database: "ventas", user: "sa", ssl: "require" },
    });
  });
  it("leaves whole what the fields cannot hold", () => {
    for (const url of ["mongodb://a:1,b:2/d", "mongodb+srv://h/d", "postgresql://h/d?options=x", "jdbc:snowflake://acc.x"]) {
      expect(isAddress(url)).toBe(true);
      expect(parseAddress(url, "postgres")).toBeNull();
    }
    expect(isAddress("db.ejemplo.test")).toBe(false);
  });
  it("writes the fields back without a password", () => {
    expect(addressOf({ kind: "postgres", host: "h", port: 0, user: "a b", database: "d" }, 5432)).toBe("postgresql://a%20b@h:5432/d");
    expect(addressOf({ kind: "jdbc", host: "h", port: 0, user: "", database: "" }, 0)).toBeNull();
  });
});
