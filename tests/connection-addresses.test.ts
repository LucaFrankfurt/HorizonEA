import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addressesIn, isLoopback, normalHost } from "../src/lib/connections/addresses";
import { coolifyIdIn, nameOfHost, registeredDomain, some } from "../src/lib/connections/hosts";

/** "https api.example.com 8443" */
const found = (value: string) => addressesIn(value).map(({ scheme, host, port }) => [scheme, host, port].filter(Boolean).join(" "));

describe("addresses in settings", () => {
  it("are reduced to scheme, host and port", () => {
    const cases: [string, string[]][] = [
      ["https://api.example.com/v1/hooks?key=SECRET#SECRET", ["https api.example.com"]],
      ["HTTPS://API.Example.com.:8443/", ["https api.example.com 8443"]],
      ["postgresql://shop:SECRET@db.example.com:5432/shop?sslmode=require", ["postgresql db.example.com 5432"]],
      ["redis://:SECRET==@cache.example.com:6379/0", ["redis cache.example.com 6379"]],
      ["postgres://shop:SEC@RET@db.example.com/shop", ["postgres db.example.com"]],
      ["jdbc:postgresql://db.example.com:5432/shop", ["postgresql db.example.com 5432"]],
      ["mongodb+srv://u:SECRET@a.example.com,b.example.com/db", ["mongodb+srv a.example.com"]],
      ["mongodb://u:SECRET@a.example.com:27017,b.example.com:27017/db", ["mongodb a.example.com 27017"]],
      ["https://a.example.com, https://b.example.com|wss://c.example.com", ["https a.example.com", "https b.example.com", "wss c.example.com"]],
      ["https://SECRET@o1.ingest.example.com/42", ["https o1.ingest.example.com"]],
      ["http://192.0.2.7:9000 http://[2001:db8::5]:80/", ["http 192.0.2.7 9000", "http 2001:db8::5 80"]],
      ["http://minio:9000", ["http minio 9000"]],
      ["https://müller.example", ["https xn--mller-kva.example"]],
    ];
    for (const [value, expected] of cases) assert.deepEqual(found(value), expected, value);
  });

  it("are found in JSON, also when it is nested or its slashes are escaped", () => {
    const value = JSON.stringify({ token_uri: "https://oauth.example.com/token", list: [{ url: "amqp://u:SECRET@mq.example.com" }], text: JSON.stringify({ deep: "https://deep.example.com" }) }).replaceAll("/", "\\/");
    assert.deepEqual(found(value), ["https oauth.example.com", "amqp mq.example.com", "https deep.example.com"]);
    assert.deepEqual(found('{"broken": "https://a.example.com"'), ["https a.example.com"]);
    const key = { type: "service_account", client_email: "x@y.example", auth_uri: "https://login.example.com/auth", token_uri: "https://oauth.example.com/token", client_x509_cert_url: "https://certs.example.com/x" };
    assert.deepEqual(found(JSON.stringify(key)), ["https oauth.example.com"], "the other pages of a key file are never called");
    assert.deepEqual(found(JSON.stringify({ firebase: key, url: "https://a.example.com" })), ["https oauth.example.com", "https a.example.com"]);
  });

  it("are left out when a part of a password could be taken for the host", () => {
    const values = [
      "postgres://shop:SECRET/x@db.example.com/shop",
      "postgres://shop.main:12/34.SECRET@db.example.com/shop",
      "postgres://shop.main:12#34.SECRET@db.example.com/shop",
      "redis://main.user:12,SECRET.x@cache.example.com",
      "tcp://db.example.com:1433;password=x@SECRET.word",
      "redis://cache.example.com:6379,password=x@SECRET.word",
      "jdbc:postgresql://db.example.com/shop?user=u&password=x@SECRET.word",
      "tcp://db.example.com password=x@SECRET.word",
      "https://shop.example.com:SECRET",
    ];
    for (const value of values) assert.deepEqual(found(value), [], value);
  });

  it("are found after the schemes of databases, queues, mail and other servers", () => {
    const schemes =
      "https wss grpc tcp socks5 postgres postgresql pgsql postgis cockroachdb redshift mysql mysql2 mariadb sqlserver mssql oracle db2 mongodb mongodb+srv cassandra neo4j neo4j+s bolt libsql clickhouse influxdb trino " +
      "redis rediss redis-sentinel valkey memcached elasticsearch opensearch amqp amqps pyamqp kafka pulsar pulsar+ssl nats mqtt mqtts stomp sb smtp smtps smtp+tls submission imaps pop3 ldap ldaps ftp sftp ssh smb nfs git+ssh rtsp syslog otlp " +
      "postgresql+asyncpg mysql+pymysql mssql+pyodbc oracle+cx cockroachdb+psycopg clickhouse+native redis+sentinel ws+unix prisma+postgres svn+ssh pg pdo-mysql pdo-pgsql sentinel sap";
    for (const scheme of schemes.split(" ")) assert.deepEqual(found(`${scheme}://u:SECRET@a.example.com:1234/x`), [`${scheme} a.example.com 1234`]);
  });

  it("are found after every scheme of JDBC, called like the driver when that says more", () => {
    const cases: [string, string[]][] = [
      ["jdbc:sap://hana.example.org:30015/?databaseName=HXE", ["sap hana.example.org 30015"]],
      ["JDBC:MySQL:Replication://db1.example.org:3306,db2.example.org/app?user=u&password=SECRET", ["mysql db1.example.org 3306"]],
      ["jdbc:mysql:loadbalance://db1.example.org:3306/app", ["mysql db1.example.org 3306"]],
      ["jdbc:mariadb:sequential://db1.example.org/app", ["mariadb db1.example.org"]],
      ["jdbc:redshift:iam://dwh.example.org:5439/dev", ["redshift dwh.example.org 5439"]],
      ["jdbc:as400://ibmi.example.org/LIB", ["as400 ibmi.example.org"]],
      ["jdbc:aws-wrapper:postgresql://db.example.org:5432/app", ["postgresql db.example.org 5432"]],
      ["https://a.example.org jdbc:as400://ibmi.example.org", ["https a.example.org", "as400 ibmi.example.org"]],
      ["jdbc:mysql:replication://shop:SECRET/x@db.example.org/app", []],
      ["jdbc:as400://localhost/LIB", []],
      ["jdbc:h2:file:///data/app", []],
      ["notjdbc:pushbullet://a.token", []],
    ];
    for (const [value, expected] of cases) assert.deepEqual(found(value), expected, value);
  });

  it("are left out after other schemes, where a token can stand in the place of the host", () => {
    const token = "o.Ab3dEfGh1JkLmNoPqRsTuVwXyZ012345";
    const id = "65f1c2a9d6fc05a1b2c3d4e5";
    for (const value of [`pushbullet://${token}/device`, `pbul://${token}`, `msg91://${id}/491700000000`, `slack://${token}`, `ntfy://${token}`, `chrome-extension://${id}/x`, `custom+notify://${token}`]) assert.deepEqual(found(value), [], value);
    assert.deepEqual(found(`https://a.example.com pushbullet://${token} redis://b.example.com`), ["https a.example.com", "redis b.example.com"]);
  });

  it("leave out this machine, placeholders, files and everything that is no address", () => {
    const values = [
      "http://localhost:3000", "http://app.localhost", "http://127.0.0.1:80", "http://0.0.0.0:80", "http://[::1]:80", "http://[::ffff:127.0.0.1]/", "http://2130706433/",
      "https://${HOST}/x", "https://{{host}}.example.com", "https://*.example.com", "https://", "https://:SECRET@/db", "https://example.com:99999",
      "file:///etc/passwd", "sqlite://data.db", "s3://my.bucket/key", "op://Private.Vault/item", "SECRET", "minio:9000", "12://x.example.com", "", "null", "{}",
      `https://a.example.com/${"x".repeat(100_000)}`,
    ];
    for (const value of values) assert.deepEqual(found(value), [], value.slice(0, 60));
  });

  it("take a long value without delay", () => {
    const started = performance.now();
    for (const value of ["a".repeat(99_000), "a://".repeat(24_000), "[".repeat(99_000), `${"a.".repeat(49_000)}://`, "jdbc:ab://".repeat(9_900), "jdbc:".repeat(19_000), `jdbc:${"a".repeat(99_000)}`]) addressesIn(value);
    assert.ok(performance.now() - started < 1000);
  });
});

describe("host names", () => {
  it("are compared in one spelling", () => {
    assert.deepEqual(["API.example.com", " api.example.com. ", "[2001:DB8::5]", "10.0.0.5"].map(normalHost), ["api.example.com", "api.example.com", "2001:db8::5", "10.0.0.5"]);
    for (const text of ["", "a b", "x/y", "u@x", "a.example.com:80", "16", "1.2.3"]) assert.equal(normalHost(text), undefined, text);
    assert.deepEqual(["localhost", "127.0.0.53", "::1", "my-localhost.example.com", "128.0.0.1"].map(isLoopback), [true, true, true, false, false]);
  });

  it("tell who has registered them", () => {
    const names = ["api.eu.example.com", "www.example.co.uk", "example.com", "gateway.seven.io", "shop-db", "192.0.2.7:80"];
    assert.deepEqual(names.map(registeredDomain), ["example.com", "example.co.uk", "example.com", "seven.io", "shop-db", "192.0.2.7:80"]);
    assert.deepEqual(names.map(nameOfHost), ["Example", "Example", "Example", "Seven", "shop-db", "192.0.2.7:80"]);
  });

  it("can carry the id of a Coolify resource", () => {
    const id = "xk4sggw0gw8cs0ocoowwks0g";
    for (const host of [id, `postgresql-${id}`, `${id}-093512345678`, `web-${id}-0935`, `${id}.192.0.2.7.sslip.io`]) assert.equal(coolifyIdIn(host), id, host);
    for (const host of ["shop-db", `${id}x`, "internationalisierungxyz.example.com"]) assert.equal(coolifyIdIn(host), undefined, host);
  });

  it("are listed in few words", () => {
    assert.deepEqual([some(["b", "a", "b"]), some(["1", "2", "3", "4"], 2)], ["a, b", "1, 2 and 2 more"]);
  });
});
