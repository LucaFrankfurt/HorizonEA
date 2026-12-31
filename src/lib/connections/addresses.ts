import { isIP } from "node:net";

/**
 * Finds the addresses of other systems in text that may contain passwords. Only
 * scheme, host and port leave this file. Where it is not certain which part is
 * the host, the address is left out: better one missing than a piece of a
 * password on the page.
 */
export interface Address {
  /** e.g. "https" or "postgresql". */
  scheme: string;
  /** In small letters, without the brackets of an IPv6 address. */
  host: string;
  /** Only when the address names one. */
  port: string | null;
}

/** In JDBC, the driver can stand in front of the scheme, as in "jdbc:mysql:replication://". */
const SCHEME = /(?<![a-z0-9+.\-_])(jdbc:(?:([a-z0-9-]{1,30}):)?)?([a-z][a-z0-9+.-]{1,29}):\/\//gi;
/**
 * After these comes a host. After any other scheme it can be a file, a bucket or
 * an access token, as in the addresses of notification services. JDBC knows no
 * tokens in that place, so there the scheme can be any.
 */
const WITH_HOST = new Set(
  [
    "http https ws wss grpc grpcs thrift tcp tcps tcp4 tcp6 udp tls ssl net.tcp opc.tcp socks socks4 socks4a socks5 socks5h",
    "postgres postgresql pgsql psql pg pdo-pgsql postgis cockroach cockroachdb redshift greenplum timescale timescaledb timescalegis edgedb gel",
    "mysql mysql2 mysqli mysqlx pdo-mysql mysqlgis mysql-connector trilogy mariadb singlestore singlestoredb memsql",
    "mssql mssqlms sqlserver sybase oracle oracledb oraclegis db2 informix-sqli firebird firebirdsql hana sap vertica teradata teradatasql exasol",
    "mongodb mongo cassandra cql scylla scylladb couchbase couchbases couchdb arangodb rethinkdb surrealdb neo4j neo4js bolt dgraph libsql prisma",
    "clickhouse clickhouses clickhousedb influxdb questdb cratedb crate druid pinot trino presto hive hive2 impala snowflake databricks",
    "redis rediss redis-sentinel sentinel redis-cluster rediscache valkey valkeys memcached memcache pymemcache hazelcast elasticsearch opensearch solr",
    "amqp amqps amqpws amqpwss pyamqp librabbitmq rabbitmq kafka kafkas pulsar nats mqtt mqtts stomp stomps activemq artemis beanstalk beanstalkd rocketmq sb smf smfs",
    "smtp smtps submission submissions lmtp imap imaps pop pop3 pops pop3s mailto mailtos ldap ldaps xmpp xmpps irc ircs sip sips",
    "ftp ftps ftpes sftp scp ssh telnet rsync smb cifs nfs dav davs webdav webdavs git svn hdfs webhdfs abfs abfss wasb wasbs rtsp rtsps rtmp rtmps",
    "dns doh ntp syslog syslogs gelf fluent fluentd statsd graphite otlp etcd consul zookeeper zk nacos dubbo rmi t3 t3s coap coaps",
  ].flatMap((schemes) => schemes.split(" ")),
);
/** Also "postgresql+asyncpg", "mongodb+srv" and "smtp+tls". */
const hasHost = (scheme: string) => scheme.split("+").some((part) => WITH_HOST.has(part));
const NAME = /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$/;
/** Longer values are keys and certificates, not settings. */
const MAX_LENGTH = 100_000;

/** The host name or IP address as everybody writes it, or undefined when it is none. */
export function normalHost(text: string): string | undefined {
  const bare = text.trim().replace(/^\[(.*)\]$/, "$1").replace(/\.$/, "");
  const url = `http://${isIP(bare) === 6 ? `[${bare}]` : bare}/`;
  if (!bare || /[/?#@\\\s]/.test(bare) || (bare.includes(":") && !isIP(bare)) || !URL.canParse(url)) return;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (host.length > 253) return;
  // A number such as "16" or "1.2.3" would count as an IP address as well.
  return isIP(host) ? (isIP(bare) ? host : undefined) : NAME.test(host) ? host : undefined;
}

/** This machine itself, or no machine at all. */
export const isLoopback = (host: string) => /^(.+\.)?localhost(\.localdomain)?$/.test(host) || /^(127\.|0\.0\.0\.0$)/.test(host) || /^(::1?|::ffff:7f.*)$/.test(host);

/** `rest` is what follows after "scheme://", up to the next address or the end. */
function authorityOf(rest: string): { host: string; port: string | null } | undefined {
  const authority = /^[^/?#\\\s"'`<>]*/.exec(rest)![0];
  // An @ further on can belong to a password that was not encoded, and then the host is somewhere else.
  if (rest.slice(authority.length).includes("@")) return;
  const at = authority.lastIndexOf("@");
  // "db:1433;password=p@ss" has no user in front of the @.
  if (/[,;&|]/.test(authority.slice(0, at + 1))) return;
  // Of several hosts of one database, the first one stands for all.
  const [first] = authority.slice(at + 1).split(/[,;&|)}]/);
  const [, name, port] = /^(\[[^\]]*\]|[^:]*)(?::(\d{1,5}))?$/.exec(first) ?? [];
  const host = name === undefined ? undefined : normalHost(name);
  return host && Number(port ?? 0) <= 65_535 ? { host, port: port ?? null } : undefined;
}

function inText(text: string): Address[] {
  const starts = [...text.matchAll(SCHEME)];
  return starts.flatMap((match, i) => {
    const [, jdbc, driver, scheme] = match.map((part) => part?.toLowerCase());
    const found = authorityOf(text.slice(match.index + match[0].length, starts[i + 1]?.index));
    const isKnown = hasHost(scheme);
    // "mysql" says more than "replication".
    return found && (isKnown || jdbc) && !isLoopback(found.host) ? [{ scheme: isKnown ? scheme : (driver ?? scheme), ...found }] : [];
  });
}

/** A key file of Google names further pages next to the one address that is really called. */
const partsOf = (node: object): unknown[] => ("type" in node && node.type === "service_account" && "token_uri" in node ? [node.token_uri] : Object.values(node));
const stringsIn = (node: unknown): string[] => (typeof node === "string" ? [node] : typeof node === "object" && node ? partsOf(node).flatMap(stringsIn) : []);

/** The texts in a JSON value, so that its quotes and escapes do not count as part of an address. */
function textsIn(value: string): string[] {
  if (/^\s*["[{]/.test(value)) {
    try {
      return stringsIn(JSON.parse(value)).flatMap(textsIn);
    } catch {
      // No JSON, so it is taken as it is.
    }
  }
  return [value];
}

/** Every address in a value, e.g. of an environment variable. */
export const addressesIn = (value: string): Address[] => (value.length > MAX_LENGTH ? [] : textsIn(value).flatMap(inText));
