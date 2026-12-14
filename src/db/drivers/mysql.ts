import type { OpenOptions, SqlExecutor } from "./types";
import { loadDriver } from "./load";
import { lazyExecutor, normalizeParam } from "./types";

const params = (values: unknown[]) => values.map(normalizeParam);

/** TiDB Cloud and most hosted MySQL require TLS; mysql2 only turns it on when asked. */
function sslFor(url: string) {
	const mode = sslModeOf(url);
	// `ssl-mode` as the MySQL client reads it (DigitalOcean, Azure URLs): REQUIRED encrypts without checking
	// the server's certificate, VERIFY_CA and VERIFY_IDENTITY check it, DISABLED and PREFERRED add nothing here.
	if (mode === "REQUIRED") return { minVersion: "TLSv1.2", rejectUnauthorized: false };
	if (mode === "VERIFY_CA" || mode === "VERIFY_IDENTITY") return { minVersion: "TLSv1.2", rejectUnauthorized: true };
	return /tidbcloud\.com|[?&]ssl(mode)?=(true|required|require|verify)/i.test(url) ? { minVersion: "TLSv1.2", rejectUnauthorized: true } : undefined;
}

function sslModeOf(url: string): string | undefined {
	return /[?&]ssl[-_]mode=([^&#]*)/i.exec(url)?.[1]?.toUpperCase();
}

/** mysql2 reads every query parameter as a connection option and warns on `ssl-mode`, which it does not know. */
export function connectionUri(url: string): string {
	const uri = url.replace(/^mysql2:/i, "mysql:").replace(/^mariadb:/i, "mysql:");
	return uri.replace(/([?&])ssl[-_]mode=[^&#]*(&?)/gi, (_, lead: string, tail: string) => (tail ? lead : "")).replace(/[?&]$/, "");
}

type Queryable = {
	query(options: { sql: string; rowsAsArray?: boolean }, values: unknown[]): Promise<[unknown, unknown]>;
};

function mysqlExecutor(queryable: Queryable, transaction?: SqlExecutor["transaction"]): SqlExecutor {
	return {
		dialect: "mysql",
		async query(sql, values, mode) {
			const [result] = await queryable.query({ sql, rowsAsArray: mode === "array" }, params(values));
			if (Array.isArray(result)) return { rows: result, affectedRows: result.length };
			const header = result as { affectedRows?: number; insertId?: number };
			return { rows: [], affectedRows: header.affectedRows ?? 0, insertId: header.insertId };
		},
		transaction,
	};
}

/** mysql2: MySQL, MariaDB, TiDB, Aurora. */
export function openMysql2({ url, shared }: OpenOptions): SqlExecutor {
	return lazyExecutor("mysql", async () => {
		const mysql = await loadDriver<typeof import("mysql2/promise")>("mysql2");
		const lib = (mysql as unknown as { default?: typeof mysql }).default ?? mysql;
		const options = {
			uri: connectionUri(url),
			ssl: sslFor(url),
			decimalNumbers: true,
			supportBigNumbers: true,
			bigNumberStrings: false,
			charset: "utf8mb4",
			timezone: "Z",
		};
		const inTransaction = async <T,>(connection: Awaited<ReturnType<typeof lib.createConnection>>, fn: (tx: SqlExecutor) => Promise<T>) => {
			await connection.beginTransaction();
			try {
				const result = await fn(mysqlExecutor(connection as unknown as Queryable));
				await connection.commit();
				return result;
			} catch (error) {
				await connection.rollback().catch(() => undefined);
				throw error;
			}
		};
		if (shared) {
			const pool = lib.createPool({ ...options, connectionLimit: 10 });
			return {
				...mysqlExecutor(pool as unknown as Queryable, async (fn) => {
					const connection = await pool.getConnection();
					try {
						return await inTransaction(connection as never, fn);
					} finally {
						connection.release();
					}
				}),
				close: () => pool.end(),
			};
		}
		const withConnection = async <T,>(fn: (connection: Awaited<ReturnType<typeof lib.createConnection>>) => Promise<T>) => {
			const connection = await lib.createConnection(options);
			try {
				return await fn(connection);
			} finally {
				await connection.end().catch(() => undefined);
			}
		};
		return {
			dialect: "mysql",
			query: (sql, values, mode) => withConnection((connection) => mysqlExecutor(connection as unknown as Queryable).query(sql, values, mode)),
			transaction: (fn) => withConnection((connection) => inTransaction(connection, fn)),
		};
	});
}

/** PlanetScale's HTTP driver (fetch, so it runs on Workers without sockets). */
export function openPlanetScale({ url }: OpenOptions): SqlExecutor {
	return lazyExecutor("mysql", async () => {
		const { connect } = await loadDriver<typeof import("@planetscale/database")>("planetscale");
		const cast = (field: { type: string }, value: string | null) => {
			if (value === null) return null;
			if (/^(INT|UINT|YEAR|DECIMAL|FLOAT|DOUBLE)/.test(field.type)) return Number(value);
			return value;
		};
		const connection = connect({ url: url.replace(/^mysql2?:/i, "https:").replace(/^(https:\/\/[^@]*@)/, "$1"), cast } as never);
		type Tx = { execute(sql: string, values?: unknown[], options?: { as?: "array" | "object" }): Promise<{ rows: unknown[]; rowsAffected: number; insertId: string }> };
		const executorFor = (target: Tx, transaction?: SqlExecutor["transaction"]): SqlExecutor => ({
			dialect: "mysql",
			async query(sql, values, mode) {
				const result = await target.execute(sql, params(values), { as: mode === "array" ? "array" : "object" });
				return { rows: result.rows, affectedRows: result.rowsAffected, insertId: result.insertId ? Number(result.insertId) : undefined };
			},
			transaction,
		});
		return executorFor(connection as unknown as Tx, (fn) => connection.transaction((tx) => fn(executorFor(tx as unknown as Tx))));
	});
}
