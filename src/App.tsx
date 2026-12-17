import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import CodeMirror, { type ReactCodeMirrorRef } from "@uiw/react-codemirror";
import { statements, stmtAt, stmtRangeAt, targetTable } from "./sqlsplit";
import { addWhere, filterCond, parseTail, quoteIdent, withTail, type FilterOp } from "./sqltail";
import { parseTsv, pasteCells, suggest } from "./newrow";
import { risk } from "./guard";
import * as qh from "./queries";
import { grouped, renameGroup } from "./groups";
import { fromUrl } from "./connurl";
import { fromFile, toFile } from "./connfile";
import { formatSql } from "./format";
import { ExplainView, type Plan } from "./ExplainView";
import { SessionsView } from "./SessionsView";
import { ChartView } from "./ChartView";
import { ValueView } from "./ValueView";
import { shortType, typeKind } from "./coltype";
import { chime } from "./chime";
import * as hist from "./history";
import { PostgreSQL, sql as sqlLang } from "@codemirror/lang-sql";
import { createTheme } from "@uiw/codemirror-themes";
import { tags as t } from "@lezer/highlight";
import {
  acceptCompletion,
  autocompletion,
  completionKeymap,
  type CompletionContext,
} from "@codemirror/autocomplete";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  keymap,
} from "@codemirror/view";
import { Prec } from "@codemirror/state";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowsLeftRight,
  EyeSlash,
  Funnel,
  LockSimple,
  ShieldWarning,
  TerminalWindow,
  SortAscending,
  SortDescending,
  SquaresFour,
  Sparkle,
  Stop,
  CheckCircle,
  Database,
  DownloadSimple,
  Copy,
  BracketsCurly,
  Confetti,
  Eye,
  Folder,
  FolderOpen,
  FloppyDisk,
  Lightning,
  LinkSimple,
  MagnifyingGlass,
  PencilSimple,
  Info,
  CaretLeft,
  CaretRight,
  CaretUp,
  CaretDown,
  Rows,
  Copy as CopyIcon,
  Eraser,
  ClipboardText,
  ClockCounterClockwise,
  Play,
  Plug,
  Plus,
  RowsPlusBottom,
  Spinner,
  Table as TableIcon,
  Star,
  ChartBar,
  Pulse,
  TextAlignLeft,
  Sun,
  Moon,
  Monitor,
  FileXls,
  Export as ExportIcon,
  AddressBook,
  Trash,
  TreeStructure,
  UploadSimple,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import "./styles.css";

/** q = ชื่อเต็มที่ quote ตามชนิด database แล้ว (ใส่ตอนโหลดรายการตาราง) */
type TableInfo = { schema: string; name: string; kind: string; q?: string };
type QueryResult = {
  columns: string[];
  rows: Record<string, unknown>[];
  affected: number;
  elapsed_ms: number;
  truncated: boolean;
  /** DELETE ที่พิมพ์จาก editor — แถวที่ถูกลบ (ว่าง + partial = เยอะเกินเก็บ) */
  deleted?: { table: string; rows: Record<string, unknown>[]; partial: boolean } | null;
  /** รันหลายคำสั่งพร้อมกัน: ผลทุกคำสั่งตามลำดับ (คำสั่งเดียว = ว่าง) */
  sets?: ResultSet[];
};
type ResultSet = Pick<QueryResult, "columns" | "rows" | "affected" | "truncated">;
type Tab = {
  id: string;
  /** ชุดผลลัพธ์ที่เลือกดูอยู่ (ตอนรันหลายคำสั่ง) */
  setIdx?: number;
  /** แผนการรันที่เปิดดูอยู่ — รัน query ปกติแล้วปิดเอง */
  plan?: Plan;
  conn: string;
  title: string;
  sql: string;
  source?: string;
  res?: QueryResult;
  err?: string;
  running?: boolean;
  /** คำสั่งที่รันแล้วได้ res นี้ — ใช้แบ่งหน้า / order by และโชว์ในสรุปผล */
  ran?: string;
  ranAt?: number;
  /** คำสั่งที่รันแล้ว error — ปุ่ม "ให้ AI แก้" ใช้ตัวนี้ */
  failed?: string;
  /** ตัวกรองจากช่อง Query: base = SQL ก่อนกรอง, sql = SQL ที่เติม where แล้ว — กรองใหม่จะเริ่มจาก base ไม่ซ้อนกัน */
  qf?: { base: string; sql: string; expr: string };
};
type ColumnInfo = {
  name: string;
  data_type: string;
  nullable: boolean;
  default: string;
  pk: boolean;
};
type Relation = { dir: "out" | "in"; name: string; other: string; def: string };
type Edge = { src: string; src_cols: string; dst: string; dst_cols: string };
type TableProps = {
  columns: ColumnInfo[];
  approx_rows: number;
  size: string;
  relations: Relation[];
};
type CsvHead = { columns: string[]; sample: string[][]; rows: number };
type CsvJob = {
  path: string;
  table: TableInfo;
  head: CsvHead;
  tcols: ColumnInfo[];
  mode: "insert" | "update";
  keys: string[];
  cols: string[];
  err?: string;
  done?: { updated: number; missing: string[] };
};
type SyncSample = { op: "+" | "~" | "-"; key: string; cells: [string, string | null, string | null][] };
type SyncPlan = {
  schema: string;
  name: string;
  diffs: string[];
  ddl: string[];
  error: string | null;
  add: number;
  change: number;
  del: number;
  sample: SyncSample[];
  done: boolean;
};
type Release = { tag_name: string; name: string; published_at: string; body: string };

const RELEASES_API = "https://api.github.com/repos/thanadon-dev/markdb/releases?per_page=20";

type Engine = "postgres" | "redshift" | "sqlite" | "mysql";
const ENGINES: { id: Engine; name: string }[] = [
  { id: "postgres", name: "PostgreSQL" },
  { id: "redshift", name: "Amazon Redshift" },
  { id: "mysql", name: "MySQL / MariaDB" },
  { id: "sqlite", name: "SQLite" },
];
/** backup / import CSV / sync ยังทำได้เฉพาะสองตัวนี้ */
const pgLike = (e?: Engine) => !e || e === "postgres" || e === "redshift";
type ConnInfo = { version: string; engine: Engine; fingerprint?: string | null };

/** ต่อ database ผ่าน SSH (bastion / jump host) — password / passphrase อยู่ใน sshPass (เก็บใน Credential Manager) */
type SshCfg = {
  on: boolean;
  host: string;
  port: string;
  user: string;
  auth: "password" | "key";
  keyPath?: string;
  /** host key ที่จำไว้ตั้งแต่ต่อครั้งแรก — ไม่ตรง = ปฏิเสธ (กันโดนดักกลางทาง) */
  fingerprint?: string;
};

type Conn = {
  id: string;
  name: string;
  engine: Engine;
  host: string;
  port: string;
  user: string;
  pass: string;
  db: string;
  ssl: boolean;
  url?: string; // connection ที่บันทึกไว้แบบเดิม (เป็น URL ล้วน)
  /** production: แถบแดง + ถามก่อนรันคำสั่งที่แก้ข้อมูล */
  prod?: boolean;
  /** อ่านอย่างเดียว: ห้ามแก้ข้อมูลทุกทาง (Postgres บังคับที่ระดับ session ด้วย) */
  readonly?: boolean;
  /** กลุ่มในแถบซ้าย — ว่าง = จัดกลุ่มตาม host อัตโนมัติ */
  group?: string;
  ssh?: SshCfg;
  sshPass?: string;
};

/** ค่า ssh ที่ส่งให้ backend — ปิดอยู่ / SQLite = null */
const sshArg = (c: Conn) =>
  c.ssh?.on && c.engine !== "sqlite"
    ? {
        host: c.ssh.host,
        port: Number(c.ssh.port) || 22,
        user: c.ssh.user,
        password: c.ssh.auth === "password" ? c.sshPass ?? "" : null,
        key_path: c.ssh.auth === "key" ? c.ssh.keyPath ?? "" : null,
        key_pass: c.ssh.auth === "key" ? c.sshPass || null : null,
        fingerprint: c.ssh.fingerprint || null,
      }
    : null;

const CONNS_KEY = "markdb.conns";
const FIND_KEY = "markdb.findMode";
const VALUE_KEY = "markdb.valuePanel";
const CONNS_OPEN_KEY = "markdb.connsOpen";
const TABS_KEY = "markdb.tabs";
const AI_KEY = "markdb.ai";
/* จำนวนแถวต่อหน้า — ใส่เป็น limit ใน SQL ที่ดับเบิลคลิกเปิดตาราง แล้วปรับได้จากแถบล่าง */
const PAGE_SIZES = [5, 15, 25, 50, 100];
const PAGE = 15;
/* แบ่งหน้า/order by ได้เฉพาะ SELECT — explain/show ต่อ limit ท้ายไม่ได้ */
const isSelect = (sql: string) => /^\s*(?:--[^\n]*\n\s*)*(select|with|table|values)\b/i.test(sql);
const ROW_H = 28;
const PORTS: Record<Engine, string> = { postgres: "5432", redshift: "5439", mysql: "3306", sqlite: "" };

const BLANK: Conn = {
  id: "",
  name: "",
  engine: "postgres",
  host: "localhost",
  port: "5432",
  user: "postgres",
  pass: "",
  db: "postgres",
  ssl: false,
};

/* โลโก้สองตัวนี้วาดเอง ไม่ได้ก๊อป asset ของแบรนด์มา — ใช้แค่รูปทรงกับสีที่จำได้
   Postgres = หัวช้าง, Redshift = ลูกบาศก์ไล่สีแดง→ม่วง ("red shift" ตรงตัว) */
const PgLogo = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
    <path
      d="M12 2.6c4.5 0 7.4 2.4 7.4 6.2 0 2.1-.5 3.6-1.4 5.4-.8 1.6-1.2 2.7-1.2 4.1 0 1.5-1 2.5-2.4 2.5-1.2 0-2-.7-2.4-2-.4 1.3-1.2 2-2.4 2-1.4 0-2.4-1-2.4-2.5 0-1.4-.4-2.5-1.2-4.1-.9-1.8-1.4-3.3-1.4-5.4 0-3.8 3.1-6.2 7.4-6.2Z"
      fill="#336791"
    />
    <circle cx="9.1" cy="9.1" r="1.05" fill="#eaf3fb" />
    <path
      d="M14.5 12.3c1 .6 1.5 1.7 1.2 2.9"
      stroke="#9dc6ea"
      strokeWidth="1.3"
      strokeLinecap="round"
      fill="none"
    />
  </svg>
);

const RsLogo = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
    <defs>
      <linearGradient id="mdb-rs" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#ff4d6d" />
        <stop offset="100%" stopColor="#8c4fff" />
      </linearGradient>
    </defs>
    <path d="M12 2.2 20.6 7v10L12 21.8 3.4 17V7Z" fill="url(#mdb-rs)" />
    <path d="M12 2.2 20.6 7 12 11.8 3.4 7Z" fill="#fff" opacity=".26" />
    <path d="M12 11.8v10L3.4 17V7Z" fill="#000" opacity=".22" />
  </svg>
);

/* SQLite = ไฟล์ database สีฟ้า, MySQL = ถังข้อมูลฟ้าเข้มคาดส้ม — รูปทรงทั่วไป ไม่ใช่โลโก้แบรนด์ */
const LiteLogo = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
    <path d="M6 2.5h8.5L19 7v14.5H6Z" fill="#0f80cc" />
    <path d="M14.5 2.5V7H19Z" fill="#7cc4f2" />
    <ellipse cx="12.5" cy="12" rx="3.6" ry="1.4" fill="#fff" opacity=".9" />
    <path d="M8.9 12v4.6c0 .8 1.6 1.4 3.6 1.4s3.6-.6 3.6-1.4V12" fill="none" stroke="#fff" strokeWidth="1.2" opacity=".9" />
  </svg>
);

const MyLogo = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
    <ellipse cx="12" cy="5.5" rx="7.5" ry="2.8" fill="#00758f" />
    <path d="M4.5 5.5v13c0 1.6 3.4 2.8 7.5 2.8s7.5-1.2 7.5-2.8v-13c0 1.6-3.4 2.8-7.5 2.8S4.5 7.1 4.5 5.5Z" fill="#00758f" />
    <path d="M4.5 11.5c0 1.6 3.4 2.8 7.5 2.8s7.5-1.2 7.5-2.8" fill="none" stroke="#f29111" strokeWidth="1.6" />
  </svg>
);

const EngineLogo = ({ engine, size }: { engine: Engine; size?: number }) =>
  engine === "redshift" ? (
    <RsLogo size={size} />
  ) : engine === "sqlite" ? (
    <LiteLogo size={size} />
  ) : engine === "mysql" ? (
    <MyLogo size={size} />
  ) : (
    <PgLogo size={size} />
  );

const mb = (n: number) => (n / 1_048_576).toFixed(1);

const uid = () => Math.random().toString(36).slice(2, 9);
/** กลุ่มใต้ schema ใน sidebar — เรียงตามนี้ */
const GROUPS = [
  { kind: "table", label: "Tables", icon: TableIcon },
  { kind: "view", label: "Views", icon: Eye },
  { kind: "foreign", label: "Foreign tables", icon: LinkSimple },
];

const qname = (t: TableInfo) => t.q ?? `${quoteIdent(t.schema)}.${quoteIdent(t.name)}`;

const Close = ({ on }: { on: () => void }) => (
  <button className="modal-x" onClick={on} title="ปิด (Esc)">
    <X size={14} weight="bold" />
  </button>
);

/* ปุ่มยืนยันสิ่งที่ลบแล้วเรียกคืนไม่ได้ — กดได้หลังรอ 3 วินาที (แถบวิ่งให้เห็นว่ารออยู่)
   แทนการให้พิมพ์ชื่อยืนยัน: กันกดพลาดได้พอ ๆ กันแต่ไม่ต้องพิมพ์อะไร */
const HoldButton = ({ onClick, children, ms = 3000 }: { onClick: () => void; children: React.ReactNode; ms?: number }) => {
  const [left, setLeft] = useState(Math.ceil(ms / 1000));
  useEffect(() => {
    const t0 = Date.now();
    const id = setInterval(() => {
      const l = Math.max(0, Math.ceil((ms - (Date.now() - t0)) / 1000));
      setLeft(l);
      if (!l) clearInterval(id);
    }, 100);
    return () => clearInterval(id);
  }, [ms]);
  return (
    <button
      className={"btn primary sm danger hold" + (left ? " wait" : "")}
      disabled={left > 0}
      onClick={onClick}
      style={{ "--hold": `${ms}ms` } as React.CSSProperties}
    >
      {left ? (
        <>
          <Spinner size={14} className="spin" /> รอ {left} วินาที…
        </>
      ) : (
        children
      )}
    </button>
  );
};

const connUrl = (c: Conn) => {
  if (c.url) return c.url;
  // SQLite: ช่อง Database เก็บ path ของไฟล์
  if (c.engine === "sqlite") return `sqlite:${c.db}`;
  const auth = c.pass
    ? `${encodeURIComponent(c.user)}:${encodeURIComponent(c.pass)}@`
    : c.user
      ? `${encodeURIComponent(c.user)}@`
      : "";
  const port = c.port || PORTS[c.engine ?? "postgres"];
  if (c.engine === "mysql")
    return `mysql://${auth}${c.host}:${port}/${encodeURIComponent(c.db)}${c.ssl ? "?ssl-mode=REQUIRED" : ""}`;
  // Redshift ปิดการต่อแบบไม่เข้ารหัสไว้ที่ cluster อยู่แล้ว — บังคับ sslmode ให้เลย
  const ssl = c.ssl || c.engine === "redshift";
  return `postgres://${auth}${c.host}:${port}/${encodeURIComponent(c.db)}${
    ssl ? "?sslmode=require" : ""
  }`;
};

/** ช่องลับใน connection → id ใน Credential Manager (password database = id, password / passphrase SSH = id:ssh) */
const SECRETS = [
  ["pass", ""],
  ["sshPass", ":ssh"],
] as const;

/* URL ที่วางไว้ในช่อง Host → แตกเป็นช่อง ไม่งั้น Database / Port / User ที่แก้ทีหลังไม่มีผล
   (เคยทำให้ host เดียวกันคนละ database ไปต่อ database เดิม) — แตกไม่ได้ก็ใช้ URL ตรง ๆ แบบเดิม */
const splitUrl = (c: Conn): Conn => {
  const p = c.url ? fromUrl(c.url) : null;
  return p ? { ...c, ...p, port: p.port || PORTS[p.engine ?? c.engine ?? "postgres"], url: undefined } : c;
};

const loadConns = (): Conn[] => {
  try {
    return JSON.parse(localStorage.getItem(CONNS_KEY) || "[]").map((c: Conn) =>
      splitUrl({ ...BLANK, ...c, engine: c.engine ?? "postgres" }),
    );
  } catch {
    return [];
  }
};

type Meta = {
  tables: TableInfo[];
  schema: Record<string, string[]>;
  /** [schema, table, column, type] ไว้ส่งให้ AI */
  cols: [string, string, string, string][];
};

const newTab = (conn: string, over: Partial<Tab> = {}): Tab => ({
  id: uid(),
  conn,
  title: "Query",
  sql: "",
  ...over,
});

/* แท็บที่เปิดค้างไว้ตอนปิดโปรแกรม — เก็บแค่ตัว query ไม่เก็บผลลัพธ์ */
const loadTabs = () => {
  try {
    const s = JSON.parse(localStorage.getItem(TABS_KEY) || "null");
    if (s?.tabs?.length)
      return { tabs: s.tabs.map((t: Tab) => newTab(t.conn ?? "", t)) as Tab[], active: s.active as string };
  } catch {
    /* localStorage เสีย — เริ่มแท็บใหม่ */
  }
  const t = newTab("");
  return { tabs: [t], active: t.id };
};

const BOOT = loadTabs();

/* ---------- AI เขียน SQL (ผ่าน claude / codex CLI ของผู้ใช้) ---------- */

type AiPrefs = { model: string; effort: string };
/* model ที่ไม่ขึ้นต้นด้วย claude- ฝั่ง Rust ส่งให้ codex CLI
   รายชื่อ Codex จริงอ่านจาก codex CLI ในเครื่องตอนเปิดแอป — ที่ฝังไว้นี้ใช้ตอนอ่านไม่ได้ */
const AI_MODELS = [
  { cli: "Claude Code", id: "claude-haiku-5-5", name: "Haiku 5.5" },
  { cli: "Claude Code", id: "claude-sonnet-5-5", name: "Sonnet 5.5" },
  { cli: "Claude Code", id: "claude-opus-5-5", name: "Opus 5.5" },
  { cli: "Claude Code", id: "claude-fable-5-1", name: "Fable 5.1" },
  { cli: "Codex", id: "gpt-5.6-terra", name: "GPT-5.6 Terra" },
  { cli: "Codex", id: "gpt-5.6-luna", name: "GPT-5.6 Luna" },
];
const AI_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

const loadAi = (): AiPrefs => {
  const def = { model: "claude-haiku-5-5", effort: "medium" };
  try {
    const p = { ...def, ...JSON.parse(localStorage.getItem(AI_KEY) || "{}") };
    // ค่าที่จำไว้เป็นรุ่นที่เลิกใช้แล้ว (เช่น claude-sonnet-5) → กลับไปค่าเริ่มต้น
    // codex: รุ่นไหนก็เก็บไว้ (รายชื่อมาจากเครื่องผู้ใช้) — ตรวจเฉพาะ claude ที่ฝังรายชื่อไว้
    return !p.model.startsWith("claude") || AI_MODELS.some((m) => m.id === p.model) ? p : { ...p, model: def.model };
  } catch {
    return def;
  }
};

const AI_TARGET: Record<Engine, string> = {
  postgres: "PostgreSQL",
  redshift: "Amazon Redshift (no recursive CTE inside a subquery, no json_agg)",
  mysql: "MySQL / MariaDB (quote identifiers with backticks, not double quotes)",
  sqlite: "SQLite (no ILIKE, no ::casts; use CAST(x AS TEXT))",
};

const aiSystem = (engine: Engine) =>
  `You write SQL for MarkDB, a desktop database client. Target database: ${AI_TARGET[engine]}.
Your reply is typed straight into the SQL editor, so reply with SQL only: no markdown fences, no prose outside SQL comments.
Start with one short "--" comment saying what the query does, written in the same language as the request. Add brief inline "--" comments only where a join or filter is not obvious.
Use only tables and columns from the schema. Double-quote identifiers that contain uppercase letters or special characters.
Write a read-only SELECT unless the request explicitly asks to change data or structure.
If the request refers to the SQL already in the editor, return the full revised query. If the request is ambiguous, pick the most likely reading and state the assumption in a comment.`;

/* โครงสร้าง DB แบบย่อ ตารางละบรรทัด: schema.table(col type, ...) */
const schemaText = (m: Meta) => {
  const by = new Map<string, string[]>();
  for (const [s, t, c, ty] of m.cols) {
    const k = `${s}.${t}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k)!.push(`${c} ${ty}`);
  }
  return [...by].map(([k, cs]) => `${k}(${cs.join(", ")})`).join("\n");
};

/* โมเดลชอบห่อด้วย ```sql แม้บอกว่าไม่ต้อง — ตัดทิ้ง รวมถึง ` ที่มาครึ่ง ๆ ระหว่าง stream */
const tidySql = (s: string) =>
  s
    .replace(/^\s*```[\w-]*\n?/, "")
    .replace(/\n?```\s*$/, "")
    .replace(/`+$/, "");

/* ดึงตารางจาก `from <schema>.<table>` ในตัว query — ใช้บอก CodeMirror ว่าคอลัมน์
   ของตารางไหนควรขึ้นเวลาพิมพ์ใน where/select โดยไม่ต้องพิมพ์ชื่อตารางนำ */
const FROM_RE = /\bfrom\s+("?)([\w$]+)\1(?:\s*\.\s*("?)([\w$]+)\3)?/i;
const tableInQuery = (sql: string) => {
  const m = FROM_RE.exec(sql);
  if (!m) return {};
  return m[4] ? { schema: m[2], table: m[4] } : { table: m[2] };
};

/* `where col = '…` / `col in ('…` — จับคอลัมน์กับสิ่งที่พิมพ์ไปแล้วในเครื่องหมายคำพูด */
const VALUE_RE =
  /(?:^|[\s(,])"?([\w$]+)"?\s*(?:=|<>|!=|ilike|like|in\s*\(\s*)\s*'([^']*)$/i;

/* เลือกตัวที่ไฮไลต์อยู่ได้ทั้ง Tab และ Enter (Enter มากับ completionKeymap อยู่แล้ว)
   acceptCompletion คืน false ตอนไม่มี popup เปิด — Tab จึงยังย่อหน้า Enter ยังขึ้นบรรทัดใหม่ปกติ */
const completionKeys = Prec.highest(
  keymap.of([{ key: "Tab", run: acceptCompletion }, ...completionKeymap]),
);

const MarkMark = () => (
  <svg
    width="19"
    height="19"
    viewBox="0 0 1024 1024"
    fill="none"
    stroke="currentColor"
    strokeWidth="74"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <path d="M298 736L298 306L512 556L726 306L726 736" />
  </svg>
);

const cellText = (v: unknown) =>
  v === null || v === undefined
    ? "NULL"
    : typeof v === "object"
      ? JSON.stringify(v)
      : String(v);

/* ค่าที่ copy ออกไป: NULL เป็นช่องว่าง ไม่ใช่คำว่า "NULL" — วางลง Excel/ที่อื่นแล้วเป็นค่าว่างจริง */
const copyText = (v: unknown) => (v === null || v === undefined ? "" : cellText(v));

/* ตัวเลขเทียบเป็นตัวเลข (ไม่งั้น "10" < "9"), ที่เหลือเทียบแบบภาษาไทย */
const compare = (a: unknown, b: unknown) => {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  const sa = cellText(a);
  const sb = cellText(b);
  const na = Number(sa);
  const nb = Number(sb);
  if (sa !== "" && sb !== "" && !Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
  return sa.localeCompare(sb, "th");
};

const cellClass = (v: unknown) =>
  v === null || v === undefined
    ? "cell null"
    : typeof v === "number"
      ? "cell num"
      : typeof v === "boolean"
        ? "cell bool"
        : "cell";

/* ระบายบรรทัดของ statement ที่เคอร์เซอร์ยืนอยู่ ให้เห็นว่า Ctrl+Enter จะรันก้อนไหน
   ponytail: คำนวณใหม่ทุกครั้งที่ขยับเคอร์เซอร์ — query ในแท็บสั้น ไม่ต้อง cache */
const stmtLine = Decoration.line({ class: "cm-stmt" });

const stmtMarks = (view: EditorView) => {
  const st = view.state;
  const cur = st.selection.main;
  // ลากคลุมเอง = รันตามที่คลุม ไม่ต้องไฮไลต์ให้สับสน
  if (!cur.empty) return Decoration.none;
  const { from, to } = stmtRangeAt(st.doc.toString(), cur.head);
  if (from >= to) return Decoration.none;
  const out = [];
  for (let p = from; p <= to; ) {
    const line = st.doc.lineAt(p);
    out.push(stmtLine.range(line.from));
    p = line.to + 1;
  }
  return Decoration.set(out);
};

const stmtHighlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = stmtMarks(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet) this.decorations = stmtMarks(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

const KIND: Record<hist.Entry["kind"], string> = {
  update: "UPDATE",
  delete: "DELETE",
  insert: "INSERT",
  truncate: "TRUNCATE",
  drop: "DROP",
};

const when = (t: number) =>
  new Date(t).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "medium" });

const editorTheme = (light: boolean) => {
  const c = light
    ? { bg: "#ffffff", fg: "#141414", sel: "#b4d2ff", match: "#dbe8ff", line: "#f6f6f6", gutter: "#a0a0a0",
        kw: "#0369a1", str: "#4d7c0f", cmt: "#8a8a8a", num: "#b45309", type: "#7e22ce", name: "#1f1f1f", op: "#475569", punct: "#6b6b6b" }
    : { bg: "#000000", fg: "#ffffff", sel: "#2f5d9e", match: "#1d3a63", line: "#0b0b0b", gutter: "#4a4a4a",
        kw: "#7dd3fc", str: "#a3e635", cmt: "#5a5a5a", num: "#fbbf24", type: "#c084fc", name: "#f0f0f0", op: "#94a3b8", punct: "#7a7a7a" };
  return createTheme({
    theme: light ? "light" : "dark",
    settings: {
      background: c.bg,
      foreground: c.fg,
      caret: c.fg,
      selection: c.sel,
      selectionMatch: c.match,
      lineHighlight: c.line,
      gutterBackground: c.bg,
      gutterForeground: c.gutter,
      gutterBorder: "transparent",
    },
    styles: [
      // keyword ใหญ่กว่าตัวอื่น 3px + ตัวหนา — กวาดตาหา SELECT/FROM/WHERE ได้ทันที
      { tag: t.keyword, color: c.kw, fontWeight: "700", fontSize: "16px" },
      { tag: [t.string, t.special(t.string)], color: c.str },
      { tag: t.comment, color: c.cmt, fontStyle: "italic" },
      { tag: [t.number, t.bool, t.null], color: c.num },
      { tag: [t.typeName, t.standard(t.name)], color: c.type },
      { tag: [t.propertyName, t.name], color: c.name },
      { tag: t.operator, color: c.op },
      { tag: t.punctuation, color: c.punct },
    ],
  });
};
const EDITOR_THEMES = { dark: editorTheme(false), light: editorTheme(true) };

/* ธีม: ค่าเริ่มต้นมืดเหมือนเดิม (คนที่อัปเดตมาไม่เจอแอปเปลี่ยนสีเอง)
   system = ตาม Windows (ไม่ใส่ data-theme ให้ CSS ใช้ prefers-color-scheme เอง) */
type Theme = "system" | "dark" | "light";
const THEME_KEY = "markdb.theme";
const THEMES: { id: Theme; name: string }[] = [
  { id: "dark", name: "มืด" },
  { id: "light", name: "สว่าง" },
  { id: "system", name: "ตามระบบ" },
];

/* ---------- ER diagram ---------- */

const NW = 178;
const NH = 34;
const GX = 258;
const GY = 56;

/* วางตารางเป็นชั้น ๆ ตาม "ความลึกของการอ้างอิง": ตารางที่ไม่ชี้ไปหาใครอยู่ซ้ายสุด
   ตารางที่ชี้ไปหามันอยู่ถัดมาทางขวา — อ่านทิศทางความสัมพันธ์ได้จากซ้ายไปขวา
   ponytail: layout แบบชั้นธรรมดา ไม่ใช่ force-directed — เส้นอาจตัดกันบ้างถ้า FK เยอะมาก */
const layout = (edges: Edge[]) => {
  const names = [...new Set(edges.flatMap((e) => [e.src, e.dst]))].sort();
  const out = new Map<string, string[]>(names.map((n) => [n, []]));
  for (const e of edges) if (e.src !== e.dst) out.get(e.src)!.push(e.dst);

  const depth = new Map<string, number>();
  const busy = new Set<string>();
  const calc = (n: string): number => {
    const known = depth.get(n);
    if (known !== undefined) return known;
    if (busy.has(n)) return 0; // FK วนกลับมาหาตัวเอง — ตัดตรงนี้ไม่ให้ลูปไม่จบ
    busy.add(n);
    const kids = out.get(n) ?? [];
    const d = kids.length ? 1 + Math.max(...kids.map(calc)) : 0;
    busy.delete(n);
    depth.set(n, d);
    return d;
  };
  names.forEach(calc);

  const perCol = new Map<number, number>();
  const nodes = names.map((name) => {
    const d = depth.get(name) ?? 0;
    const row = perCol.get(d) ?? 0;
    perCol.set(d, row + 1);
    return { name, x: d * GX, y: row * GY, links: 0 };
  });
  const at = new Map(nodes.map((n) => [n.name, n]));
  for (const e of edges) {
    const a = at.get(e.src);
    const b = at.get(e.dst);
    if (a) a.links++;
    if (b && b !== a) b.links++;
  }

  const w = Math.max(...nodes.map((n) => n.x + NW), 1) + 40;
  const h = Math.max(...nodes.map((n) => n.y + NH), 1) + 40;
  return { nodes, at, w, h };
};

/* นำเข้า CSV: Insert เป็นแถวใหม่ หรือ Update แถวที่มีอยู่ โดยจับคู่ด้วยคอลัมน์ key */
function CsvModal({
  job,
  set,
  run,
  busy,
}: {
  job: CsvJob;
  set: (j: CsvJob | null) => void;
  run: () => void;
  busy: boolean;
}) {
  const shared = job.tcols.filter((c) => job.head.columns.includes(c.name));
  const skipped = job.head.columns.filter((h) => !job.tcols.some((c) => c.name === h));
  const up = job.mode === "update";
  const show = [...job.keys, ...job.cols];
  const at = show.map((c) => job.head.columns.indexOf(c));
  const ready = !up || (job.keys.length > 0 && job.cols.length > 0);
  // คอลัมน์เดียวเป็นทั้ง key และคอลัมน์ที่แก้พร้อมกันไม่ได้ — ติ๊กฝั่งหนึ่งแล้วเอาออกจากอีกฝั่ง
  const toggle = (k: "keys" | "cols", name: string) => {
    const other = k === "keys" ? "cols" : "keys";
    set({
      ...job,
      err: undefined,
      [k]: job[k].includes(name) ? job[k].filter((x) => x !== name) : [...job[k], name],
      [other]: job[other].filter((x) => x !== name),
    });
  };
  const close = () => set(null);

  return (
    <div className="overlay">
      <div className="modal wide">
        <Close on={close} />
        <h3>
          <UploadSimple size={17} weight="duotone" /> นำเข้า CSV → {job.table.name}
        </h3>
        <p className="csvpath">
          {job.path} · {job.head.rows.toLocaleString()} แถว
        </p>

        {job.done ? (
          <>
            <div className="testres ok">
              <CheckCircle size={16} weight="fill" />
              <span>อัปเดตแล้ว {job.done.updated.toLocaleString()} แถว</span>
            </div>
            {job.done.missing.length > 0 && (
              <div className="warn csvmiss">
                <div>
                  ไม่เจอ key ในตาราง {job.done.missing.length.toLocaleString()} แถว — ข้ามไป ไม่ได้แก้อะไร
                </div>
                <div className="path">{job.done.missing.join(" · ")}</div>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="seg csvmode">
              <button className={up ? "" : "on"} onClick={() => set({ ...job, mode: "insert", err: undefined })}>
                <RowsPlusBottom size={14} weight="duotone" /> เพิ่มแถวใหม่ (Insert)
              </button>
              <button className={up ? "on" : ""} onClick={() => set({ ...job, mode: "update", err: undefined })}>
                <PencilSimple size={14} weight="duotone" /> แก้แถวที่มีอยู่ (Update)
              </button>
            </div>

            {up ? (
              <>
                <p>
                  <b>Key</b> = คอลัมน์ที่ใช้หาแถว (ปกติคือ primary key) · <b>แก้</b> = คอลัมน์ที่จะเขียนทับด้วยค่าจากไฟล์
                  — คอลัมน์ที่ไม่ได้ติ๊กไม่ถูกแตะ
                </p>
                <div className="cols">
                  <div className="csvrow head">
                    <span>คอลัมน์ที่มีทั้งในไฟล์และในตาราง</span>
                    <span>Key</span>
                    <span>แก้</span>
                  </div>
                  {shared.map((c) => (
                    <div className="csvrow" key={c.name}>
                      <span>
                        {c.pk && "🔑 "}
                        {c.name}
                        <em>{c.data_type}</em>
                      </span>
                      <input
                        type="checkbox"
                        checked={job.keys.includes(c.name)}
                        onChange={() => toggle("keys", c.name)}
                      />
                      <input
                        type="checkbox"
                        checked={job.cols.includes(c.name)}
                        onChange={() => toggle("cols", c.name)}
                      />
                    </div>
                  ))}
                </div>
                {skipped.length > 0 && <p className="csvskip">ไม่มีในตาราง ข้ามไป: {skipped.join(", ")}</p>}
                {show.length > 0 && (
                  <table className="csvprev">
                    <thead>
                      <tr>
                        {show.map((c) => (
                          <th key={c}>
                            {job.keys.includes(c) && "🔑 "}
                            {c}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {job.head.sample.map((r, i) => (
                        <tr key={i}>
                          {at.map((j, k) => (
                            <td key={k}>{r[j] ?? ""}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <p className="csvnote">
                  ช่องว่าง / NULL = NULL · ทั้งไฟล์รันใน transaction เดียว — error หรือ key ตรงเกิน 1 แถว
                  ยกเลิกทั้งหมด ไม่มีอะไรถูกแก้
                </p>
              </>
            ) : (
              <p>ทุกแถวในไฟล์จะถูก insert เป็นแถวใหม่ ตามชื่อคอลัมน์ในหัวไฟล์</p>
            )}
            {job.err && (
              <div className="testres bad">
                <WarningCircle size={16} weight="fill" />
                <span>{job.err}</span>
              </div>
            )}
          </>
        )}

        <div className="modal-foot">
          {job.done ? (
            <button className="btn primary sm" onClick={close}>
              ปิด
            </button>
          ) : (
            <>
              <button className="btn sm" onClick={close}>
                ยกเลิก
              </button>
              <button className="btn primary sm" onClick={run} disabled={!ready || busy}>
                {busy ? "กำลังทำ…" : up ? "อัปเดต" : `นำเข้า ${job.head.rows.toLocaleString()} แถว`}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const tid = (t: { schema: string; name: string }) => `${t.schema}.${t.name}`;
const nul = (v: string | null) => (v === null ? "NULL" : v);

/* Truncate preset: ตั้งชุดตารางที่จะล้างไว้ล่วงหน้า (เช่นเคลียร์ข้อมูล UAT ก่อนขึ้นจริง)
   สร้างแล้วยังไม่ล้างอะไร — ล้างเมื่อกดรัน + พิมพ์ชื่อ connection ยืนยันเท่านั้น */
type TruncPreset = { id: string; name: string; conn: string; /** `schema.name` */ tables: string[] };
const TRUNC_KEY = "markdb.truncpresets";
const loadPresets = (): TruncPreset[] => {
  try {
    const v = JSON.parse(localStorage.getItem(TRUNC_KEY) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

type TruncView =
  | { k: "list" }
  | { k: "edit"; p: TruncPreset }
  | { k: "run"; p: TruncPreset }
  | { k: "done"; p: TruncPreset; n: number };

function TruncModal({
  conns,
  live,
  first,
  busy,
  setBusy,
  close,
  done,
  logIt,
}: {
  conns: Conn[];
  live: Record<string, Meta>;
  first: string;
  busy: boolean;
  setBusy: (b: boolean) => void;
  close: () => void;
  done: (conn: string) => void;
  logIt: (e: { kind: "truncate"; table: string }, conn: string) => void;
}) {
  const [presets, setPresets] = useState(loadPresets);
  useEffect(() => localStorage.setItem(TRUNC_KEY, JSON.stringify(presets)), [presets]);
  const [view, setView] = useState<TruncView>({ k: "list" });
  const [filter, setFilter] = useState("");
  const [confirm, setConfirm] = useState("");
  const [err, setErr] = useState("");
  /** ตารางที่มี FK ชี้เข้ามา (นอก preset) — โผล่เมื่อ TRUNCATE ชน FK เพื่อถามว่าจะล้างด้วยไหม */
  const [refs, setRefs] = useState<TableInfo[] | null>(null);

  const conn = (id: string) => conns.find((c) => c.id === id);
  const name = (id: string) => conn(id)?.name ?? "(connection ถูกลบแล้ว)";
  const tablesOf = (id: string) => (live[id]?.tables ?? []).filter((t) => t.kind === "table");
  /** ตารางใน preset ที่ยังมีอยู่จริง + ชื่อที่หายไป */
  const resolve = (p: TruncPreset) => {
    const all = tablesOf(p.conn);
    return {
      found: all.filter((t) => p.tables.includes(tid(t))),
      missing: p.tables.filter((id) => !all.some((t) => tid(t) === id)),
    };
  };
  const go = (v: TruncView) => (setView(v), setErr(""), setConfirm(""), setFilter(""), setRefs(null));

  const newPreset = () => {
    const c = conns.find((x) => x.id === first && live[x.id]) ?? conns.find((x) => live[x.id]);
    if (!c) return setErr("ต้องเชื่อมต่อ connection ก่อนถึงจะเลือกตารางได้");
    go({ k: "edit", p: { id: uid(), name: "", conn: c.id, tables: [] } });
  };

  const save = (p: TruncPreset) => {
    const q = { ...p, name: p.name.trim() };
    setPresets(presets.some((x) => x.id === q.id) ? presets.map((x) => (x.id === q.id ? q : x)) : [...presets, q]);
    go({ k: "list" });
  };

  const run = async (p: TruncPreset, extra: TableInfo[] = []) => {
    const ts = [...resolve(p).found, ...extra];
    setBusy(true);
    setErr("");
    try {
      await invoke("truncate_many", { conn: p.conn, tables: ts.map(qname) });
      ts.forEach((t) => logIt({ kind: "truncate", table: qname(t) }, p.conn));
      done(p.conn);
      go({ k: "done", p, n: ts.length });
    } catch (e) {
      const msg = String(e);
      // ชน FK: หาตารางที่อ้างอิงเข้ามา แล้วถามว่าจะล้างด้วยไหม (ไม่ล้างเองเงียบ ๆ)
      if (!extra.length && /referenced in a foreign key/i.test(msg)) {
        try {
          const have = new Set(ts.map(tid));
          const r = await invoke<[string, string][]>("truncate_refs", { conn: p.conn, tables: ts.map(qname) });
          const more = r.filter(([s, n]) => !have.has(`${s}.${n}`)).map(([schema, name]) => ({ schema, name, kind: "table" }));
          if (more.length) return setRefs(more);
        } catch {
          /* หาไม่ได้ก็โชว์ error เดิม */
        }
      }
      setErr(msg);
    } finally {
      setBusy(false);
    }
  };

  let body: React.ReactNode;
  let foot: React.ReactNode;
  if (view.k === "edit") {
    const p = view.p;
    const all = tablesOf(p.conn);
    const list = all.filter((t) => tid(t).toLowerCase().includes(filter.toLowerCase()));
    const stale = p.tables.filter((id) => !all.some((t) => tid(t) === id));
    const set = (tables: string[]) => setView({ k: "edit", p: { ...p, tables } });
    const toggle = (id: string) => set(p.tables.includes(id) ? p.tables.filter((x) => x !== id) : [...p.tables, id]);
    body = (
      <>
        <div className="syncends">
          <input
            autoFocus
            placeholder="ชื่อ preset เช่น เคลียร์ UAT"
            value={p.name}
            onChange={(e) => setView({ k: "edit", p: { ...p, name: e.target.value } })}
          />
          <span>@</span>
          <select
            value={p.conn}
            onChange={(e) => setView({ k: "edit", p: { ...p, conn: e.target.value, tables: [] } })}
          >
            {conns
              .filter((c) => live[c.id] || c.id === p.conn)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
        </div>
        <input
          className="syncfilter"
          placeholder="ค้นหาตาราง…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <div className="cols synclist">
          <label className="check syncrow head">
            <input
              type="checkbox"
              checked={list.length > 0 && list.every((t) => p.tables.includes(tid(t)))}
              onChange={(e) =>
                set(
                  e.target.checked
                    ? [...new Set([...p.tables, ...list.map(tid)])]
                    : p.tables.filter((x) => !list.some((t) => tid(t) === x)),
                )
              }
            />
            เลือกทั้งหมด ({list.length}) · เลือกแล้ว {p.tables.length}
          </label>
          {stale.map((id) => (
            <label key={id} className="check syncrow">
              <input type="checkbox" checked onChange={() => toggle(id)} />
              {id} <em>ไม่พบในฐานข้อมูล</em>
            </label>
          ))}
          {list.map((t) => (
            <label key={tid(t)} className="check syncrow">
              <input type="checkbox" checked={p.tables.includes(tid(t))} onChange={() => toggle(tid(t))} />
              {t.name}
              {t.schema !== "public" && <em>{t.schema}</em>}
            </label>
          ))}
        </div>
      </>
    );
    foot = (
      <>
        <button className="btn sm" onClick={() => go({ k: "list" })}>
          ยกเลิก
        </button>
        <button className="btn primary sm" disabled={!p.name.trim() || !p.tables.length} onClick={() => save(p)}>
          บันทึก preset
        </button>
      </>
    );
  } else if (view.k === "run") {
    const p = view.p;
    const c = conn(p.conn);
    const { found, missing } = resolve(p);
    const ok = confirm === c?.name && !busy && found.length > 0;
    body = (
      <>
        <div className="warn">
          <div>
            ล้างข้อมูล <b>{found.length} ตาราง</b> ใน <b>{name(p.conn)}</b>
            {c?.prod && <em className="envtag prod">PROD</em>}
          </div>
          <div className="path">{found.map((t) => tid(t)).join(", ")}</div>
          {missing.length > 0 && <div>ไม่พบ (ข้าม): {missing.join(", ")}</div>}
          <div>ทุกแถวในตารางเหล่านี้จะหายหมด โครงสร้างยังอยู่ — กู้คืนไม่ได้ ควร Backup ก่อน</div>
        </div>
        {refs && (
          <div className="warn">
            <div>
              มี {refs.length} ตารางนอก preset ที่มี foreign key ชี้มาที่ตารางข้างบน จึงล้างไม่ได้ถ้าไม่ล้างตัวเหล่านี้ด้วย:
            </div>
            <div className="path">{refs.map(tid).join(", ")}</div>
            <div>จะล้างตารางเหล่านี้ด้วยไหม? (ข้อมูลในตารางเหล่านี้จะหายหมดเช่นกัน — preset ไม่ถูกแก้)</div>
          </div>
        )}
        <p className="syncconfirm">
          พิมพ์ <b>{name(p.conn)}</b> เพื่อยืนยัน
        </p>
        <input
          autoFocus
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && ok && !refs && run(p)}
        />
      </>
    );
    foot = (
      <>
        <button className="btn sm" onClick={() => go({ k: "list" })} disabled={busy}>
          ย้อนกลับ
        </button>
        {refs ? (
          <>
            <button className="btn sm" onClick={() => setRefs(null)} disabled={busy}>
              ไม่ล้างตัวที่อ้างอิง
            </button>
            <button className="btn primary sm danger" disabled={!ok} onClick={() => run(p, refs)}>
              {busy ? "กำลังล้าง…" : `ล้างรวมตารางที่อ้างอิง (${found.length + refs.length} ตาราง)`}
            </button>
          </>
        ) : (
          <button className="btn primary sm danger" disabled={!ok} onClick={() => run(p)}>
            {busy ? "กำลังล้าง…" : `ล้าง ${found.length} ตาราง`}
          </button>
        )}
      </>
    );
  } else if (view.k === "done") {
    body = (
      <div className="testres ok">
        <CheckCircle size={16} weight="fill" />
        <span>
          ล้างข้อมูล {view.n} ตารางใน {name(view.p.conn)} เสร็จแล้ว
        </span>
      </div>
    );
    foot = (
      <button className="btn primary sm" onClick={() => go({ k: "list" })}>
        ปิด
      </button>
    );
  } else {
    body = presets.length ? (
      <div className="cols synclist">
        {presets.map((p) => {
          const c = conn(p.conn);
          const off = !live[p.conn] ? "ต้องเชื่อมต่อก่อน" : c?.readonly ? "connection นี้อ่านอย่างเดียว" : "";
          return (
            <div key={p.id} className="syncrow">
              <span>
                <b>{p.name}</b> <em>{name(p.conn)} · {p.tables.length} ตาราง</em>
              </span>
              <span className="truncbtns">
                <button className="btn sm" onClick={() => go({ k: "edit", p })}>
                  แก้
                </button>
                <button
                  className="btn sm"
                  onClick={() => setPresets(presets.filter((x) => x.id !== p.id))}
                  title="ลบ preset (ไม่แตะข้อมูลใน database)"
                >
                  ลบ
                </button>
                <button className="btn sm danger" disabled={!!off} title={off} onClick={() => go({ k: "run", p })}>
                  รัน…
                </button>
              </span>
            </div>
          );
        })}
      </div>
    ) : (
      <p>ยังไม่มี preset — สร้างชุดตารางที่จะล้างไว้ก่อน แล้วค่อยกดรันตอนที่พร้อม</p>
    );
    foot = (
      <>
        <button className="btn sm" onClick={close}>
          ปิด
        </button>
        <button className="btn primary sm" onClick={newPreset}>
          <Plus size={14} weight="bold" /> สร้าง preset
        </button>
      </>
    );
  }

  return (
    <div className="overlay">
      <div className="modal wide syncmodal">
        <Close on={() => !busy && close()} />
        <h3>
          <Eraser size={17} weight="duotone" /> Truncate preset
        </h3>
        {body}
        {err && <p className="bad">{err}</p>}
        <div className="modal-foot">{foot}</div>
      </div>
    </div>
  );
}

/* Sync: ทำให้ตารางในปลายทางเหมือนต้นทางทั้งโครงสร้างและข้อมูล
   เลือกตาราง → ตรวจสอบ (preview ไม่เขียนอะไร) → พิมพ์ชื่อปลายทางยืนยัน → สำรองแล้ว sync */
function SyncModal({
  conns,
  live,
  first,
  picked,
  busy,
  setBusy,
  close,
  done,
}: {
  conns: Conn[];
  live: Record<string, Meta>;
  first: string;
  picked: TableInfo | null;
  busy: boolean;
  setBusy: (b: boolean) => void;
  close: () => void;
  done: (dst: string) => void;
}) {
  const [src, setSrc] = useState(first);
  const [dst, setDst] = useState(() => conns.find((c) => c.id !== first)?.id ?? "");
  const [sel, setSel] = useState<string[]>(picked ? [tid(picked)] : []);
  /** คอลัมน์ที่เลือกต่อตาราง — ไม่มี key = ทุกคอลัมน์ */
  const [cols, setCols] = useState<Record<string, string[]>>({});
  const [openC, setOpenC] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [del, setDel] = useState(true);
  const [plans, setPlans] = useState<SyncPlan[] | null>(null);
  const [alter, setAlter] = useState<string[]>([]);
  const [openT, setOpenT] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [result, setResult] = useState<{ plans: SyncPlan[]; backup: string } | null>(null);
  const [err, setErr] = useState("");

  const name = (id: string) => conns.find((c) => c.id === id)?.name ?? id;
  const tables = (live[src]?.tables ?? []).filter((t) => t.kind === "table");
  const list = tables.filter((t) => tid(t).toLowerCase().includes(filter.toLowerCase()));
  const chosen = tables
    .filter((t) => sel.includes(tid(t)))
    .map((t) => ({ schema: t.schema, name: t.name, cols: cols[tid(t)] ?? [] }));
  const colsOf = (t: { schema: string; name: string }) =>
    (live[src]?.cols ?? []).filter(([s, n]) => s === t.schema && n === t.name).map(([, , c]) => c);
  // เลือกครบทุกคอลัมน์ = ลบ key ทิ้ง กลับไปเป็น "ทุกคอลัมน์" (คอลัมน์ที่เพิ่มทีหลังจะติดไปด้วย)
  const pickCols = (id: string, all: string[], next: string[]) => {
    const { [id]: _, ...rest } = cols;
    setCols(next.length === all.length ? rest : { ...rest, [id]: all.filter((c) => next.includes(c)) });
  };
  const go = (plans ?? []).filter((p) => !p.error && (p.diffs.length === 0 || alter.includes(tid(p))));
  const sum = (k: "add" | "change" | "del") => go.reduce((n, p) => n + p[k], 0);
  const toggle = (id: string) => setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);

  const check = async () => {
    setBusy(true);
    setErr("");
    try {
      const ps = await invoke<SyncPlan[]>("sync_plan", { src, dst, tables: chosen });
      setPlans(ps);
      setOpenT(ps.find((p) => !p.error && (p.diffs.length || p.add + p.change + p.del))?.name ?? null);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
    const backup = await save({
      title: `เก็บข้อมูลเดิมของ ${name(dst)} ไว้ก่อน sync`,
      defaultPath: `${name(dst)}-before-sync-${stamp}.sql`,
      filters: [{ name: "SQL", extensions: ["sql"] }],
    });
    if (!backup) return;
    setBusy(true);
    setErr("");
    try {
      const ps = await invoke<SyncPlan[]>("sync_apply", { src, dst, tables: chosen, alter, delete: del, backup });
      setResult({ plans: ps, backup });
      done(dst);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const counts = (p: SyncPlan) =>
    p.add + p.change + p.del === 0 ? (
      <span className="okc">ข้อมูลตรงกันแล้ว</span>
    ) : (
      <>
        <span className="addc">+{p.add}</span>
        <span className="chgc">~{p.change}</span>
        <span className={"delc" + (del ? "" : " off")} title={del ? "จะถูกลบ" : "ไม่ลบ"}>
          −{p.del}
        </span>
      </>
    );

  return (
    <div className="overlay">
      <div className="modal wide syncmodal">
        <Close on={() => !busy && close()} />
        <h3>
          <ArrowsLeftRight size={17} weight="duotone" /> Sync ตาราง
        </h3>
        <div className="syncends">
          <select
            value={src}
            disabled={!!plans}
            onChange={(e) => {
              const v = e.target.value;
              setSrc(v);
              setSel([]);
              setCols({});
              if (v === dst) setDst(conns.find((c) => c.id !== v)?.id ?? "");
            }}
          >
            {conns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <span>→</span>
          <select value={dst} disabled={!!plans} onChange={(e) => setDst(e.target.value)}>
            {conns
              .filter((c) => c.id !== src)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
        </div>

        {result ? (
          <>
            <div className="testres ok">
              <CheckCircle size={16} weight="fill" />
              <span>
                Sync เข้า {name(dst)} เสร็จ — {result.plans.filter((p) => p.done).length} ตาราง
              </span>
            </div>
            <div className="cols syncres">
              {result.plans.map((p) => (
                <div key={tid(p)} className={p.done ? "" : "skip"}>
                  <b>{p.name}</b>
                  <span>
                    {p.done
                      ? `+${p.add} ~${p.change} −${del ? p.del : 0}${p.diffs.length ? " · แก้โครงสร้างแล้ว" : ""}`
                      : `ข้าม — ${p.error ?? "โครงสร้างไม่ตรง"}`}
                  </span>
                </div>
              ))}
            </div>
            <p className="csvpath">
              ข้อมูลเดิมของ {name(dst)} สำรองไว้ที่ {result.backup} — ใช้ปุ่ม Restore (ตอนเชื่อมต่อ {name(dst)}{" "}
              อยู่) เพื่อย้อนกลับ
            </p>
          </>
        ) : confirm !== null ? (
          <>
            <div className="warn">
              <div>
                ปลายทาง <b>{name(dst)}</b> · {go.length} ตาราง · +{sum("add")} ~{sum("change")}{" "}
                {del ? `−${sum("del")}` : "(ไม่ลบแถว)"}
              </div>
              {go.some((p) => p.diffs.length > 0) && (
                <div>
                  แก้โครงสร้าง:{" "}
                  {go
                    .filter((p) => p.diffs.length > 0)
                    .map((p) => p.name)
                    .join(", ")}
                </div>
              )}
              {plans!.length > go.length && (
                <div>
                  ข้าม:{" "}
                  {plans!
                    .filter((p) => !go.includes(p))
                    .map((p) => p.name)
                    .join(", ")}
                </div>
              )}
              <div>
                กดแล้วจะให้เลือกที่เก็บไฟล์สำรองข้อมูลเดิมของ {name(dst)} ก่อน · ทุกตารางรันใน transaction เดียว
                พังกลางทางจะไม่มีอะไรถูกแก้
              </div>
            </div>
            <p className="syncconfirm">
              พิมพ์ <b>{name(dst)}</b> เพื่อยืนยัน
            </p>
            <input
              autoFocus
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && confirm === name(dst) && !busy && apply()}
            />
          </>
        ) : plans ? (
          <>
            <p>
              คลิกชื่อตารางเพื่อดูรายละเอียด · <span className="addc">+เพิ่ม</span>{" "}
              <span className="chgc">~แก้</span> <span className="delc">−ลบ</span>
            </p>
            <div className="cols synclist">
              {plans.map((p) => {
                const id = tid(p);
                const open = openT === p.name;
                const alt = alter.includes(id);
                return (
                  <div key={id} className="syncplan">
                    <button className="synchead" onClick={() => setOpenT(open ? null : p.name)}>
                      <CaretRight size={11} className={open ? "caret open" : "caret"} />
                      <b>{p.name}</b>
                      {p.schema !== "public" && <em>{p.schema}</em>}
                      {cols[id] && <em>เฉพาะ {cols[id].join(", ")}</em>}
                      <span className="syncstat">
                        {p.error ? (
                          <span className="badc">ข้าม — {p.error}</span>
                        ) : (
                          <>
                            {p.diffs.length > 0 && (
                              <span className="warnc">โครงสร้างต่าง {p.diffs.length} จุด</span>
                            )}
                            {counts(p)}
                          </>
                        )}
                      </span>
                    </button>
                    {!p.error && p.diffs.length > 0 && (
                      <div className="seg syncalt">
                        <button className={alt ? "" : "on"} onClick={() => setAlter(alter.filter((x) => x !== id))}>
                          ข้ามตารางนี้
                        </button>
                        <button className={alt ? "on" : ""} onClick={() => setAlter([...alter, id])}>
                          ALTER ให้เหมือนต้นทาง
                        </button>
                      </div>
                    )}
                    {open && !p.error && (
                      <div className="syncbody">
                        {p.diffs.length > 0 && (
                          <>
                            <ul>
                              {p.diffs.map((d) => (
                                <li key={d}>{d}</li>
                              ))}
                            </ul>
                            <pre>{p.ddl.join(";\n")};</pre>
                          </>
                        )}
                        {p.sample.length > 0 && (
                          <table className="csvprev syncsample">
                            <tbody>
                              {p.sample.map((s, i) => (
                                <tr key={i}>
                                  <td className={{ "+": "addc", "~": "chgc", "-": "delc" }[s.op]}>
                                    {s.op === "-" ? "−" : s.op}
                                  </td>
                                  <td>{s.key}</td>
                                  <td>
                                    {s.op === "~"
                                      ? s.cells.map(([c, o, n]) => (
                                          <span key={c} className="cellchg">
                                            {c}: <s>{nul(o)}</s> → <b>{nul(n)}</b>
                                          </span>
                                        ))
                                      : s.op === "+"
                                        ? s.cells.map(([c, , n]) => `${c}=${nul(n)}`).join("  ")
                                        : del
                                          ? "มีแค่ในปลายทาง — จะถูกลบ"
                                          : "มีแค่ในปลายทาง — ไม่ลบ"}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                        {p.add + p.change + p.del > p.sample.length && (
                          <p className="csvskip">
                            ตัวอย่าง {p.sample.length} จาก {p.add + p.change + p.del} แถว
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <label className="check syncdel">
              <input type="checkbox" checked={del} onChange={(e) => setDel(e.target.checked)} />
              ลบแถวที่มีแค่ใน {name(dst)} (ให้ตรงกันทุกแถว)
            </label>
          </>
        ) : (
          <>
            <p>
              เลือกตารางจาก <b>{name(src)}</b> ที่จะทำให้ <b>{name(dst) || "—"}</b> เหมือนกันทั้งโครงสร้างและข้อมูล —
              กดตรวจสอบแล้วจะเห็น preview ก่อน ยังไม่มีอะไรถูกแก้
            </p>
            <input
              className="syncfilter"
              placeholder="ค้นหาตาราง…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <div className="cols synclist">
              <label className="check syncrow head">
                <input
                  type="checkbox"
                  checked={list.length > 0 && list.every((t) => sel.includes(tid(t)))}
                  onChange={(e) =>
                    setSel(
                      e.target.checked
                        ? [...new Set([...sel, ...list.map(tid)])]
                        : sel.filter((x) => !list.some((t) => tid(t) === x)),
                    )
                  }
                />
                เลือกทั้งหมด ({list.length})
              </label>
              {list.map((t) => {
                const id = tid(t);
                const all = colsOf(t);
                const mine = cols[id] ?? all;
                return (
                  <div key={id}>
                    <div className="syncrow">
                      <label className="check">
                        <input type="checkbox" checked={sel.includes(id)} onChange={() => toggle(id)} />
                        {t.name}
                        {t.schema !== "public" && <em>{t.schema}</em>}
                      </label>
                      {sel.includes(id) && all.length > 0 && (
                        <button
                          className={"synccolbtn" + (cols[id] ? " on" : "")}
                          onClick={() => setOpenC(openC === id ? null : id)}
                        >
                          {cols[id] ? `${mine.length}/${all.length} คอลัมน์` : "ทุกคอลัมน์"}
                          <CaretRight size={10} className={openC === id ? "caret open" : "caret"} />
                        </button>
                      )}
                    </div>
                    {sel.includes(id) && openC === id && (
                      <div className="synccols">
                        <p className="csvskip">
                          เทียบและเขียนแค่คอลัมน์ที่เลือก + primary key · คอลัมน์อื่นในปลายทางไม่ถูกแตะ · แถวใหม่ได้ค่า
                          default ในคอลัมน์ที่ไม่ได้เลือก
                        </p>
                        {all.map((c) => (
                          <label className="check" key={c}>
                            <input
                              type="checkbox"
                              checked={mine.includes(c)}
                              // ต้องเหลืออย่างน้อยหนึ่ง — ว่างแปลว่า "ทุกคอลัมน์" ฝั่ง backend
                              disabled={mine.length === 1 && mine[0] === c}
                              onChange={() =>
                                pickCols(id, all, mine.includes(c) ? mine.filter((x) => x !== c) : [...mine, c])
                              }
                            />
                            {c}
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {err && (
          <div className="testres bad">
            <WarningCircle size={16} weight="fill" />
            <span>{err}</span>
          </div>
        )}

        <div className="modal-foot">
          {result ? (
            <button className="btn primary sm" onClick={close}>
              ปิด
            </button>
          ) : confirm !== null ? (
            <>
              <button className="btn sm" onClick={() => setConfirm(null)} disabled={busy}>
                ย้อนกลับ
              </button>
              <button
                className="btn primary sm danger"
                onClick={apply}
                disabled={confirm !== name(dst) || busy}
              >
                {busy ? "กำลัง sync…" : `Sync เข้า ${name(dst)}`}
              </button>
            </>
          ) : plans ? (
            <>
              <button
                className="btn sm"
                onClick={() => {
                  setPlans(null);
                  setErr("");
                }}
              >
                เลือกตารางใหม่
              </button>
              <button className="btn sm" onClick={check} disabled={busy}>
                ตรวจสอบอีกครั้ง
              </button>
              <button className="btn primary sm" onClick={() => setConfirm("")} disabled={!go.length}>
                Sync {go.length} ตาราง
              </button>
            </>
          ) : (
            <>
              <button className="btn sm" onClick={close}>
                ยกเลิก
              </button>
              <button className="btn primary sm" onClick={check} disabled={!sel.length || !dst || busy}>
                {busy ? "กำลังตรวจสอบ…" : `ตรวจสอบ ${sel.length} ตาราง`}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function ErDiagram({ edges, onOpen }: { edges: Edge[]; onOpen: (t: string) => void }) {
  const { nodes, at, w, h } = useMemo(() => layout(edges), [edges]);
  const [view, setView] = useState({ x: 20, y: 20, k: 1 });
  const [hot, setHot] = useState("");

  if (!edges.length)
    return <div className="empty">ยังไม่พบ foreign key ใน database นี้</div>;

  const drag = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const v = view;
    const move = (ev: MouseEvent) =>
      setView({ ...v, x: v.x + ev.clientX - x0, y: v.y + ev.clientY - y0 });
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  return (
    <div
      className="er"
      onMouseDown={drag}
      onWheel={(e) =>
        setView((v) => ({ ...v, k: Math.min(2.4, Math.max(0.25, v.k * (e.deltaY < 0 ? 1.12 : 0.89))) }))
      }
    >
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid meet">
        <defs>
          <marker id="tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0,0 L8,4 L0,8 z" style={{ fill: "var(--dim)" }} />
          </marker>
        </defs>
        <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
          {edges.map((e, i) => {
            const a = at.get(e.src)!;
            const b = at.get(e.dst)!;
            const on = hot === e.src || hot === e.dst;
            if (a === b)
              return (
                <path
                  key={i}
                  className={"erlink" + (on ? " on" : "")}
                  markerEnd="url(#tip)"
                  d={`M${a.x + NW},${a.y + 10} c40,-16 40,32 0,16`}
                />
              );
            const sx = a.x;
            const sy = a.y + NH / 2;
            const dx = b.x + NW;
            const dy = b.y + NH / 2;
            return (
              <path
                key={i}
                className={"erlink" + (on ? " on" : "")}
                markerEnd="url(#tip)"
                d={`M${sx},${sy} C${sx - 70},${sy} ${dx + 70},${dy} ${dx},${dy}`}
              >
                <title>{`${e.src}.${e.src_cols} → ${e.dst}.${e.dst_cols}`}</title>
              </path>
            );
          })}
          {nodes.map((n) => (
            <g
              key={n.name}
              className={"ernode" + (hot === n.name ? " on" : "")}
              transform={`translate(${n.x},${n.y})`}
              onMouseEnter={() => setHot(n.name)}
              onMouseLeave={() => setHot("")}
              onClick={() => onOpen(n.name)}
            >
              <rect width={NW} height={NH} rx="9" />
              <text x="12" y={NH / 2 + 4}>
                {n.name.length > 22 ? n.name.slice(0, 21) + "…" : n.name}
              </text>
              <text className="cnt" x={NW - 12} y={NH / 2 + 4} textAnchor="end">
                {n.links}
              </text>
              <title>{`${n.name} — คลิกเพื่อเปิด`}</title>
            </g>
          ))}
        </g>
      </svg>
      <div className="erhint">ลากเพื่อเลื่อน · สกรอลเพื่อซูม · คลิกตารางเพื่อเปิด</div>
    </div>
  );
}

/* ---------- result grid (memo: พิมพ์ใน editor แล้วตารางไม่ re-render) ---------- */

const Grid = memo(function Grid({
  res,
  pk,
  editable,
  filter,
  mode,
  onEdit,
  onCopy,
  onSelect,
  onExportJson,
  onOrder,
  serverOrder,
  dialect,
  newCols,
  onInsert,
  onFilter,
  onPasteCells,
  onCell,
  types,
}: {
  res: QueryResult;
  pk: string[];
  editable: boolean;
  filter: string;
  mode: "grid" | "record";
  onEdit: (rowIndex: number, column: string, value: string | null) => void;
  onCopy: (text: string) => void;
  onSelect: (rows: number[]) => void;
  onExportJson: (rows: Record<string, unknown>[]) => void;
  /** order by ฝั่ง server (แก้ SQL แล้วรันใหม่) — ไม่มี = ผลลัพธ์นี้แก้ SQL ไม่ได้ */
  onOrder?: (col: string, dir: "asc" | "desc" | null) => void;
  /** order by ที่อยู่ใน SQL ตอนนี้ ไว้โชว์ลูกศรที่หัวคอลัมน์ */
  serverOrder?: string | null;
  /** ชนิด database ของแท็บ — quote ชื่อคอลัมน์ให้ตรงกับที่ order by ใส่ไว้ */
  dialect?: Engine;
  /** คอลัมน์ของตารางเป้าหมาย (type/default) — มี = โชว์แถวใหม่จาง ๆ ท้ายตารางให้พิมพ์เพิ่มแถวได้ */
  newCols?: ColumnInfo[];
  /** insert แถวใหม่ — ค่าว่าง = ไม่ส่ง ให้ DB ใส่ DEFAULT, "NULL" = null; throw = error ไปโชว์ที่แถว */
  onInsert?: (rows: Record<string, string>[]) => Promise<void>;
  /** คลิกขวาที่ cell → กรองด้วยค่านี้ (เติม where ใน SQL แล้วรันใหม่) — ไม่มี = SQL นี้แก้ไม่ได้ */
  onFilter?: (col: string, op: FilterOp, v: unknown) => void;
  /** วางจาก Excel ทับ cell ที่คลุม — value null = NULL, cut = จำนวนช่องที่เกินขอบตาราง */
  onPasteCells?: (changes: { ri: number; col: string; value: string | null }[], cut: number) => void;
  /** cell ที่เคอร์เซอร์อยู่ — ให้แผง Value โชว์ค่าเต็ม */
  onCell?: (cell: { col: string; v: unknown } | null) => void;
  /** type ของแต่ละคอลัมน์ (รู้เมื่อ query มาจากตารางเดียว) — โชว์ป้ายสีที่หัวคอลัมน์ */
  types?: Record<string, string>;
}) {
  const parent = useRef<HTMLDivElement>(null);
  // cur ชี้ด้วย "ลำดับที่เห็นบนจอ" (index ใน order) ไม่ใช่ index จริงของแถว
  // การกดลูกศรจึงเดินตามที่ตาเห็นแม้กำลังกรองหรือเรียงอยู่
  const [cur, setCur] = useState<{ r: number; c: number } | null>(null);
  const [sel, setSel] = useState<Set<number>>(() => new Set());
  const [menu, setMenu] = useState<{ x: number; y: number; cell?: { col: string; v: unknown } } | null>(null);
  // ช่องตั้งต้นของการคลุม — คู่กับ cur เป็นมุมตรงข้ามของสี่เหลี่ยมที่เลือกอยู่
  const [mark, setMark] = useState<{ r: number; c: number } | null>(null);
  const dragging = useRef(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [sort, setSort] = useState<{ col: string; dir: "asc" | "desc" } | null>(null);
  // ลำดับ/ซ่อนคอลัมน์ที่ผู้ใช้ลากสลับ — อยู่แค่ในผลลัพธ์นี้ รันใหม่หรือเปิดแอปใหม่ก็กลับเป็นเหมือนเดิม
  const [colOrder, setColOrder] = useState<string[] | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [headMenu, setHeadMenu] = useState<{ x: number; y: number; col: string } | null>(null);
  const [colDrag, setColDrag] = useState<{ col: string; over: string | null } | null>(null);
  const colDown = useRef<{ col: string; x: number } | null>(null);
  // แถวใหม่ท้ายตาราง: ghost = ค่าที่พิมพ์ค้างไว้ (null = ยังไม่ได้เริ่ม), gcol = ช่องที่กำลังพิมพ์
  const [ghost, setGhost] = useState<Record<string, string> | null>(null);
  const [gcol, setGcol] = useState(0);
  const [gerr, setGerr] = useState("");
  const [gsaving, setGsaving] = useState(false);
  const ghostEl = useRef<HTMLDivElement>(null);
  const colMeta = useMemo(
    () => Object.fromEntries((newCols ?? []).map((c) => [c.name, c])) as Record<string, ColumnInfo>,
    [newCols],
  );
  const cols = useMemo(
    () => (colOrder ?? res.columns).filter((c) => !hidden.has(c)),
    [colOrder, hidden, res.columns],
  );

  const widthOf = useMemo(() => {
    const m: Record<string, number> = {};
    for (const c of res.columns) {
      const sample = res.rows
        .slice(0, 40)
        .reduce((w, r) => Math.max(w, cellText(r[c]).length), c.length + (types?.[c] ? shortType(types[c]).length + 2 : 0));
      m[c] = Math.min(440, Math.max(88, sample * 7.4 + 28));
    }
    return m;
  }, [res, types]);
  const widths = useMemo(() => cols.map((c) => widthOf[c]), [cols, widthOf]);
  const template = useMemo(() => widths.map((w) => `${w}px`).join(" "), [widths]);

  /* เรียงลำดับฝั่ง client บน "ลำดับ index" ไม่ใช่ตัว rows — index เดิมจึงยังใช้อ้าง
     ตอนแก้ค่าได้ถูกแถว และไม่ต้องยิง query ใหม่ */
  const order = useMemo(() => {
    const q = filter.trim().toLowerCase();
    let idx = res.rows.map((_, i) => i);
    // กรองจากข้อมูลที่โหลดมาแล้ว ไม่ยิง query ใหม่ — พิมพ์แล้วเห็นผลทันที
    if (q)
      idx = idx.filter((i) =>
        res.columns.some((c) => cellText(res.rows[i][c]).toLowerCase().includes(q)),
      );
    if (!sort) return idx;
    const sign = sort.dir === "asc" ? 1 : -1;
    return idx.sort((a, b) => {
      const va = res.rows[a][sort.col];
      const vb = res.rows[b][sort.col];
      const an = va === null || va === undefined;
      const bn = vb === null || vb === undefined;
      if (an || bn) return an && bn ? 0 : an ? 1 : -1; // ค่าว่างไปท้ายเสมอ ไม่ว่าเรียงทางไหน
      return compare(va, vb) * sign;
    });
  }, [res, sort, filter]);

  // ผูกกับ columns ไม่ใช่ res ทั้งก้อน — แก้ค่าทีนึง res เปลี่ยน object ใหม่ทุกครั้ง
  // ถ้า reset ตามนั้นเคอร์เซอร์จะเด้งหายทุกครั้งที่กด Enter บันทึก
  useEffect(() => {
    setCur(null);
    setMark(null);
    setEditing(false);
    setSel(new Set());
    setColOrder(null);
    setHidden(new Set());
    setGhost(null);
    setGerr("");
  }, [res.columns]);

  useEffect(() => {
    const ri = cur ? order[cur.r] : undefined;
    const col = cur ? cols[cur.c] : undefined;
    onCell?.(ri !== undefined && col !== undefined ? { col, v: res.rows[ri][col] } : null);
  }, [cur, order, cols, res.rows, onCell]);

  // ปล่อยเมาส์นอกตารางก็ต้องจบการลาก ไม่งั้นค้างคลุมตามเมาส์ต่อ
  useEffect(() => {
    const up = () => (dragging.current = false);
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);

  const rv = useVirtualizer({
    count: order.length,
    getScrollElement: () => parent.current,
    estimateSize: () => ROW_H,
    overscan: 12,
  });

  const cycleSort = (c: string) =>
    setSort((s) =>
      s?.col !== c ? { col: c, dir: "asc" } : s.dir === "asc" ? { col: c, dir: "desc" } : null,
    );

  const clampR = (r: number) => Math.max(0, Math.min(order.length - 1, r));
  const clampC = (c: number) => Math.max(0, Math.min(cols.length - 1, c));

  // แถวที่อยู่ในช่วงที่คลุม ส่งให้ toolbar ด้วย — Delete row / คลิกขวา copy จะได้ตรงกับที่เห็น
  const selectRows = (a: number, b: number) => {
    const rows = order.slice(Math.min(a, b), Math.max(a, b) + 1);
    setSel(new Set(rows));
    onSelect(rows);
  };

  /* ย้ายเคอร์เซอร์แล้วยุบช่วงให้เหลือช่องเดียว */
  const moveTo = (r: number, c: number) => {
    if (!order.length) return;
    const rr = clampR(r);
    const cc = clampC(c);
    setCur({ r: rr, c: cc });
    setMark({ r: rr, c: cc });
    selectRows(rr, rr);
    rv.scrollToIndex(rr);
  };

  /* ขยายช่วงจาก mark เดิมไปถึงช่องใหม่ — ใช้ทั้ง shift+click, shift+ลูกศร และลากเมาส์ */
  const extendTo = (r: number, c: number, scroll = true) => {
    if (!order.length) return;
    const rr = clampR(r);
    const cc = clampC(c);
    if (!scroll && cur?.r === rr && cur.c === cc) return;
    setCur({ r: rr, c: cc });
    selectRows(mark?.r ?? rr, rr);
    if (scroll) rv.scrollToIndex(rr);
  };

  /* ลากคลุมแล้วเมาส์ชิดขอบ/ออกนอกตาราง: เลื่อนตารางไปเรื่อย ๆ และขยายช่วงตาม
     ยิ่งห่างขอบยิ่งเลื่อนเร็ว — แถวที่ยังไม่ render จะโผล่ขึ้นมาเองตอนเลื่อน */
  const extendRef = useRef(extendTo);
  extendRef.current = extendTo;
  useEffect(() => {
    let raf = 0;
    let pt: { x: number; y: number } | null = null;
    const tick = () => {
      raf = 0;
      const el = parent.current;
      if (!dragging.current || !pt || !el) return;
      const r = el.getBoundingClientRect();
      const top = r.top + ((el.querySelector(".grid-head") as HTMLElement | null)?.offsetHeight ?? 0);
      const edge = 28;
      const speed = (d: number) => Math.min(28, Math.ceil(d / 3));
      let dy = 0;
      let dx = 0;
      if (pt.y < top + edge) dy = -speed(top + edge - pt.y);
      else if (pt.y > r.bottom - edge) dy = speed(pt.y - (r.bottom - edge));
      if (pt.x < r.left + edge) dx = -speed(r.left + edge - pt.x);
      else if (pt.x > r.right - edge) dx = speed(pt.x - (r.right - edge));
      if (!dx && !dy) return;
      el.scrollTop += dy;
      el.scrollLeft += dx;
      const x = Math.min(Math.max(pt.x, r.left + 4), r.right - 4);
      const y = Math.min(Math.max(pt.y, top + 4), r.bottom - 4);
      const cell = document.elementFromPoint(x, y)?.closest("[data-r]") as HTMLElement | null;
      if (cell) extendRef.current(Number(cell.dataset.r), Number(cell.dataset.c), false);
      raf = requestAnimationFrame(tick);
    };
    const move = (e: MouseEvent) => {
      if (!dragging.current) return;
      pt = { x: e.clientX, y: e.clientY };
      if (!raf) raf = requestAnimationFrame(tick);
    };
    window.addEventListener("mousemove", move);
    return () => {
      window.removeEventListener("mousemove", move);
      cancelAnimationFrame(raf);
    };
  }, []);

  /* ลากหัวคอลัมน์ไปวางที่คอลัมน์อื่น — ใช้เมาส์เอง ไม่ใช้ HTML5 drag
     (Tauri บน Windows ดัก drag ของ OS ไว้ทำ file drop ทำให้ HTML5 drag ใช้ไม่ได้) */
  const moveCol = (from: string, to: string) => {
    const all = colOrder ?? res.columns;
    const rest = all.filter((c) => c !== from);
    const ti = rest.indexOf(to);
    rest.splice(all.indexOf(from) < all.indexOf(to) ? ti + 1 : ti, 0, from);
    setColOrder(rest);
    setCur(null);
    setMark(null);
  };
  useEffect(() => {
    const move = (e: MouseEvent) => {
      const d = colDown.current;
      if (!d) return;
      if (!colDrag && Math.abs(e.clientX - d.x) < 5) return;
      const over = (
        document.elementFromPoint(e.clientX, e.clientY)?.closest("[data-col]") as HTMLElement | null
      )?.dataset.col;
      setColDrag({ col: d.col, over: over && over !== d.col ? over : null });
    };
    const up = () => {
      colDown.current = null;
      if (!colDrag) return;
      if (colDrag.over) moveCol(colDrag.col, colDrag.over);
      // ปล่อยไว้หนึ่งจังหวะ ให้ click ที่ตามมาหลังปล่อยเมาส์รู้ว่าเพิ่งลาก ไม่ใช่คลิกเรียง
      setTimeout(() => setColDrag(null));
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  });

  /* กดเมาส์ที่ช่อง: ธรรมดา = เริ่มคลุมใหม่, Shift = ขยายจากเดิม, Ctrl = สลับทีละแถว */
  const pick = (vr: number, ci: number, e: React.MouseEvent) => {
    if (e.shiftKey && cur) return extendTo(vr, ci);
    setCur({ r: vr, c: ci });
    setMark({ r: vr, c: ci });
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(sel);
      const ri = order[vr];
      if (!next.delete(ri)) next.add(ri);
      setSel(next);
      onSelect([...next]);
    } else {
      selectRows(vr, vr);
    }
  };

  /* สี่เหลี่ยมที่คลุมอยู่ตอนนี้ — มุมหนึ่งคือ mark อีกมุมคือ cur */
  const rect =
    cur && mark
      ? {
          r1: Math.min(mark.r, cur.r),
          r2: Math.max(mark.r, cur.r),
          c1: Math.min(mark.c, cur.c),
          c2: Math.max(mark.c, cur.c),
        }
      : null;
  const manyCells = !!rect && (rect.r1 !== rect.r2 || rect.c1 !== rect.c2);

  /* ค่าในช่วงที่คลุม เป็น tab-separated — วางลง Excel ได้ตรงรูป */
  const rectTsv = () => {
    if (!rect) return "";
    const inRect = cols.slice(rect.c1, rect.c2 + 1);
    return order
      .slice(rect.r1, rect.r2 + 1)
      .map((i) => inRect.map((c) => copyText(res.rows[i][c])).join("\t"))
      .join("\n");
  };

  // เรียงตามที่เห็นบนจอ ไม่ใช่ตามลำดับที่คลิก — copy/export จะได้ตรงกับตา
  const picked = () => order.filter((i) => sel.has(i)).map((i) => res.rows[i]);
  const asTsv = (rows: Record<string, unknown>[]) =>
    rows.map((r) => cols.map((c) => copyText(r[c])).join("\t")).join("\n");

  const startEdit = (r: number, c: number, initial?: string) => {
    if (!editable) return;
    const v = res.rows[order[r]][cols[c]];
    setCur({ r, c });
    setDraft(initial ?? (v === null || v === undefined ? "" : cellText(v)));
    setEditing(true);
  };

  /* บันทึกแล้วไปต่อ: 1 = ลงแถวล่าง (Enter), 2 = ไปคอลัมน์ขวา (Tab)
     โหมด record เรียงคอลัมน์ลงมา "ล่าง" จึงหมายถึงคอลัมน์ถัดไป ไม่ใช่แถวถัดไป */
  const commit = (move: 1 | 2) => {
    if (!cur) return;
    const ri = order[cur.r];
    const col = cols[cur.c];
    setEditing(false);
    parent.current?.focus();
    if (draft !== cellText(res.rows[ri][col]))
      onEdit(ri, col, draft.toUpperCase() === "NULL" ? null : draft);
    if (mode === "record")
      setCur({ r: cur.r, c: Math.min(cols.length - 1, cur.c + 1) });
    else moveTo(move === 1 ? cur.r + 1 : cur.r, move === 2 ? cur.c + 1 : cur.c);
  };

  /* ช่องแก้ค่า — ใช้ตัวเดียวกันทั้งโหมด grid และ record */
  const editBox = (key?: string) => (
    <div key={key} className="cell editing">
      <input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => setEditing(false)}
        onKeyDown={(e) => {
          const save =
            e.key === "Enter" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s");
          if (save) {
            e.preventDefault();
            commit(1);
          } else if (e.key === "Tab") {
            e.preventDefault();
            commit(2);
          } else if (e.key === "Escape") {
            e.preventDefault();
            setEditing(false);
            parent.current?.focus();
          }
        }}
      />
    </div>
  );

  const onKey = (e: React.KeyboardEvent) => {
    if (editing) return;
    if (!cur) {
      if (e.key.startsWith("Arrow")) {
        e.preventDefault();
        moveTo(0, 0);
      }
      return;
    }
    const k = e.key;
    const jump = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[k];
    if (jump) {
      e.preventDefault();
      const to = [cur.r + jump[0], cur.c + jump[1]] as const;
      if (e.shiftKey) extendTo(to[0], to[1]);
      else moveTo(to[0], to[1]);
    } else if (k === "Tab") {
      e.preventDefault();
      moveTo(cur.r, cur.c + (e.shiftKey ? -1 : 1));
    } else if (k === "PageDown" || k === "PageUp") {
      e.preventDefault();
      moveTo(cur.r + (k === "PageDown" ? 20 : -20), cur.c);
    } else if (k === "Enter" || k === "F2") {
      e.preventDefault();
      startEdit(cur.r, cur.c);
    } else if (k === "Escape") {
      setCur(null);
      setMark(null);
    } else if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "a") {
      // Ctrl+A คลุมทั้งผลลัพธ์
      e.preventDefault();
      setMark({ r: 0, c: 0 });
      setCur({ r: order.length - 1, c: cols.length - 1 });
      selectRows(0, order.length - 1);
    } else if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "c") {
      e.preventDefault();
      onCopy(manyCells ? rectTsv() : copyText(res.rows[order[cur.r]][cols[cur.c]]));
    } else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // พิมพ์ตัวอักษรทับได้เลยแบบสเปรดชีต ไม่ต้องดับเบิลคลิกก่อน
      e.preventDefault();
      startEdit(cur.r, cur.c, k);
    }
  };

  /* ---------- แถวใหม่ท้ายตาราง ---------- */
  const ghostOn = !!onInsert && !!newCols && mode === "grid";
  const startGhost = (ci: number) => {
    setGhost((g) => g ?? {});
    setGcol(ci);
    setCur(null);
    setMark(null);
    setEditing(false);
  };
  const closeGhost = () => {
    setGhost(null);
    setGerr("");
    parent.current?.focus();
  };
  /* Enter หรือคลิกออกนอกแถว = insert ทันที, ยังไม่ได้พิมพ์อะไรเลย = แค่ปิด
     many = วางหลายแถวจาก Excel ลงแถวใหม่ — insert ทั้งหมดใน transaction เดียว */
  const saveGhost = async (many?: Record<string, string>[]) => {
    if (!onInsert || gsaving) return;
    const batch = (many ?? (ghost ? [ghost] : [])).filter((r) => Object.values(r).some((v) => v !== ""));
    if (!batch.length) return many ? undefined : closeGhost();
    setGsaving(true);
    setGerr("");
    try {
      await onInsert(batch);
      // พร้อมพิมพ์แถวต่อไปเลย — แถวที่เพิ่งบันทึกไปต่อท้ายตาราง ต้องเลื่อนตามลงไป
      setGhost({});
      // แถวถัดไปเริ่มที่ช่องแรกที่ต้องพิมพ์เอง ข้าม id ที่ DB รันให้
      const first = cols.findIndex((c) => colMeta[c] && suggest(colMeta[c]).hint !== "auto");
      setGcol(Math.max(0, first));
      requestAnimationFrame(() => parent.current && (parent.current.scrollTop = parent.current.scrollHeight));
    } catch (e) {
      setGerr(String(e)); // ค่าที่พิมพ์ยังอยู่ แก้แล้วกด Enter ใหม่ได้
    } finally {
      setGsaving(false);
    }
  };
  const saveRef = useRef(saveGhost);
  saveRef.current = saveGhost;
  const gerrRef = useRef(gerr);
  gerrRef.current = gerr;
  const ghostOpen = ghost !== null;
  useEffect(() => {
    if (!ghostOpen) return;
    const down = (e: MouseEvent) => {
      // พังไปแล้วรอบนึงก็ไม่ลองซ้ำทุกคลิก — ให้ผู้ใช้แก้ค่าหรือกด Esc เอง
      if (!ghostEl.current?.contains(e.target as Node) && !gerrRef.current) saveRef.current();
    };
    window.addEventListener("mousedown", down);
    return () => window.removeEventListener("mousedown", down);
  }, [ghostOpen]);

  const setG = (c: string, v: string) => {
    setGhost((g) => ({ ...(g ?? {}), [c]: v }));
    setGerr("");
  };
  const ghostKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation(); // ไม่ให้ไปโดนคีย์ลัดของตาราง (ลูกศร/พิมพ์ทับ)
    const c = cols[gcol];
    const k = e.key;
    if (k === "Tab") {
      e.preventDefault();
      // ช่องว่าง + Tab = รับค่าที่แนะนำ (uuid, เวลาตอนนี้, default) แล้วไปช่องถัดไป
      if (!e.shiftKey && !(ghost?.[c] ?? "") && colMeta[c]) {
        const f = suggest(colMeta[c]).fill;
        if (f !== null) setG(c, f);
      }
      const n = cols.length;
      let i = gcol;
      do i = (i + (e.shiftKey ? -1 : 1) + n) % n;
      while (!colMeta[cols[i]] && i !== gcol);
      setGcol(i);
    } else if (k === "Enter") {
      e.preventDefault();
      saveGhost();
    } else if (k === "Escape") {
      e.preventDefault();
      closeGhost();
    } else if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "d") {
      // Ctrl+D = เอาค่าจากแถวสุดท้ายที่เห็นลงมา เหมือน Excel
      e.preventDefault();
      const last = order[order.length - 1];
      if (last !== undefined) {
        const v = res.rows[last][c];
        setG(c, v === null || v === undefined ? "NULL" : cellText(v));
      }
    }
  };
  /* วางลงแถวใหม่: ค่าเดียว = วางลงช่องตามปกติ, แถวเดียวหลายคอลัมน์ = เติมเรียงไปทางขวา (ยังไม่บันทึก)
     หลายแถว = insert เลยทั้งหมด — ช่องที่ห้ามว่างแต่ไม่ได้วาง (uuid, เวลา) เติมค่าแนะนำให้ทีละแถว */
  const ghostPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    if (!/[\t\n]/.test(text.replace(/\r?\n$/, ""))) return;
    e.preventDefault();
    const rows = parseTsv(text).map((r) => {
      const o: Record<string, string> = {};
      r.forEach((v, x) => {
        const c = cols[gcol + x];
        if (c && colMeta[c]) o[c] = v;
      });
      return o;
    });
    if (rows.length === 1) {
      setGhost((g) => ({ ...(g ?? {}), ...rows[0] }));
      setGerr("");
      return;
    }
    for (const r of rows)
      for (const m of Object.values(colMeta))
        if (!r[m.name] && !m.nullable && !m.default) {
          const f = suggest(m).fill;
          if (f !== null) r[m.name] = f;
        }
    saveGhost(rows);
  };
  const dirty = !!ghost && Object.values(ghost).some((v) => v !== "");
  const ghostRow = ghostOn && (
    <div
      ref={ghostEl}
      className={
        "ghostrow" + (ghost ? " on" : "") + (dirty ? " dirty" : "") + (gerr ? " bad" : "") + (gsaving ? " saving" : "")
      }
      style={{ gridTemplateColumns: template }}
    >
      {cols.map((c, ci) => {
        const m = colMeta[c];
        const hint = m ? suggest(m).hint : "";
        if (ghost && gcol === ci && m)
          return (
            <div key={c} className="cell editing">
              <input
                autoFocus
                value={ghost[c] ?? ""}
                placeholder={hint}
                disabled={gsaving}
                onChange={(e) => setG(c, e.target.value)}
                onKeyDown={ghostKey}
                onPaste={ghostPaste}
              />
            </div>
          );
        const v = ghost?.[c] ?? "";
        return (
          <div
            key={c}
            className={"cell" + (v ? "" : " hint") + (m ? "" : " off")}
            title={
              m
                ? `${c} · ${m.data_type}${m.default ? ` · default ${m.default}` : ""}${m.nullable ? "" : " · NOT NULL"}
Tab = เติมค่าที่แนะนำ · Enter = บันทึก · Esc = ยกเลิก · Ctrl+D = ค่าจากแถวบน`
                : `${c} ไม่ใช่คอลัมน์ของตาราง ใส่ค่าไม่ได้`
            }
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              if (m) startGhost(ci);
            }}
          >
            {v || (!ghost && ci === 0 ? "＋ แถวใหม่" : hint)}
          </div>
        );
      })}
    </div>
  );

  /* โหมด record — หนึ่งแถว คอลัมน์เรียงลงมา ใช้ cur ตัวเดียวกับ grid
     สลับโหมดไปมาจึงยังยืนอยู่ที่แถวเดิม */
  if (mode === "record") {
    const vr = Math.min(Math.max(cur?.r ?? 0, 0), Math.max(0, order.length - 1));
    const row = order.length ? res.rows[order[vr]] : null;
    const go = (d: number) => {
      setEditing(false);
      const nr = Math.max(0, Math.min(order.length - 1, vr + d));
      setCur({ r: nr, c: cur?.c ?? 0 });
      // บอก toolbar ด้วยว่าตอนนี้ยืนอยู่แถวไหน ปุ่ม Delete row จะได้ทำงานในโหมดนี้
      if (order.length) onSelect([order[nr]]);
    };
    return (
      <div
        className="result record"
        ref={parent}
        tabIndex={0}
        onKeyDown={(e) => {
          if (editing) return;
          const step = { PageDown: 1, PageUp: -1, ArrowRight: 1, ArrowLeft: -1 }[e.key];
          if (step) {
            e.preventDefault();
            go(step);
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setCur({
              r: vr,
              c: Math.max(
                0,
                Math.min(cols.length - 1, (cur?.c ?? 0) + (e.key === "ArrowDown" ? 1 : -1)),
              ),
            });
          } else if ((e.key === "Enter" || e.key === "F2") && cur) {
            e.preventDefault();
            startEdit(vr, cur.c);
          }
        }}
      >
        <div className="rec-head">
          <button onClick={() => go(-1)} disabled={vr <= 0} title="แถวก่อนหน้า (←)">
            <CaretLeft size={14} weight="bold" />
          </button>
          <b>Row #{order.length ? vr + 1 : 0}</b>
          <span>จาก {order.length.toLocaleString()} แถว</span>
          <button
            onClick={() => go(1)}
            disabled={vr >= order.length - 1}
            title="แถวถัดไป (→)"
          >
            <CaretRight size={14} weight="bold" />
          </button>
        </div>
        {!row ? (
          <div className="nomatch">{filter ? `ไม่มีแถวที่ตรงกับ “${filter}”` : "ไม่มีแถว"}</div>
        ) : (
          <div className="rec-body">
            {cols.map((c, ci) => (
              <div key={c} className={"rec-row" + (cur?.c === ci ? " on" : "")}>
                <div className={"rec-name" + (pk.includes(c) ? " pk" : "")}>
                  {pk.includes(c) ? `🔑 ${c}` : c}
                </div>
                {editing && cur?.c === ci ? (
                  editBox()
                ) : (
                  <div
                    className={cellClass(row[c])}
                    title={cellText(row[c])}
                    onMouseDown={() => (setCur({ r: vr, c: ci }), onSelect([order[vr]]))}
                    onDoubleClick={() =>
                      editable ? startEdit(vr, ci) : onCopy(copyText(row[c]))
                    }
                  >
                    {cellText(row[c])}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="result grid"
      ref={parent}
      tabIndex={0}
      onKeyDown={onKey}
      onPaste={(e) => {
        // เฉพาะตอนโฟกัสอยู่ที่ตาราง — วางใน input ของ cell/แถวใหม่ให้ input จัดการเอง
        if (e.target !== e.currentTarget || !editable || !onPasteCells || !cur) return;
        const text = e.clipboardData.getData("text");
        if (!text) return;
        e.preventDefault();
        const box = rect ?? { r1: cur.r, r2: cur.r, c1: cur.c, c2: cur.c };
        const { cells, cut } = pasteCells(parseTsv(text), box, order.length, cols.length);
        onPasteCells(
          cells.map(({ r, c, v }) => ({
            ri: order[r],
            col: cols[c],
            value: v === "" || v.toUpperCase() === "NULL" ? null : v,
          })),
          cut,
        );
      }}
    >
      <div className="grid-head" style={{ gridTemplateColumns: template }}>
        {cols.map((c) => {
          const srv =
            serverOrder === `${quoteIdent(c, dialect)} asc` ? "▲" : serverOrder === `${quoteIdent(c, dialect)} desc` ? "▼" : "";
          return (
            <div
              key={c}
              data-col={c}
              className={
                (pk.includes(c) ? "pk" : "") +
                (sort?.col === c || srv ? " sorted" : "") +
                (colDrag?.col === c ? " dragging" : "") +
                (colDrag?.over === c ? " dropto" : "")
              }
              title={`${c}${types?.[c] ? ` · ${types[c]}` : ""} — คลิก = เรียงในหน้านี้ · ลาก = ย้ายคอลัมน์ · คลิกขวา = order by และอื่น ๆ`}
              onMouseDown={(e) => {
                if (e.button === 0) colDown.current = { col: c, x: e.clientX };
              }}
              onClick={() => !colDrag && cycleSort(c)}
              onContextMenu={(e) => {
                e.preventDefault();
                setHeadMenu({ x: e.clientX, y: e.clientY, col: c });
              }}
            >
              {pk.includes(c) ? `🔑 ${c}` : c}
              {types?.[c] && <b className={"htype t-" + typeKind(types[c])}>{shortType(types[c])}</b>}
              {sort?.col === c ? (
                <i>{sort.dir === "asc" ? "▲" : "▼"}</i>
              ) : (
                srv && <i title="order by ใน SQL">{srv}</i>
              )}
            </div>
          );
        })}
      </div>
      {!order.length && filter && <div className="nomatch">ไม่มีแถวที่ตรงกับ “{filter}”</div>}
      <div className="grid-body" style={{ height: rv.getTotalSize() }}>
        {rv.getVirtualItems().map((vi) => {
          const ri = order[vi.index];
          const row = res.rows[ri];
          return (
            <div
              key={vi.key}
              className={"grid-row" + (sel.has(ri) ? " sel" : "")}
              style={{
                gridTemplateColumns: template,
                height: ROW_H,
                transform: `translateY(${vi.start}px)`,
              }}
              onMouseDown={(e) => {
                // คลิกพื้นที่ว่างขวาสุดของแถว (เลยคอลัมน์สุดท้าย) ให้เลือกแถวได้เหมือนกัน
                if (e.button === 0 && e.target === e.currentTarget) pick(vi.index, 0, e);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                if (!sel.has(ri)) {
                  setMark({ r: vi.index, c: 0 });
                  setCur({ r: vi.index, c: 0 });
                  setSel(new Set([ri]));
                  onSelect([ri]);
                }
                const at = (e.target as HTMLElement).closest("[data-c]") as HTMLElement | null;
                const col = at ? cols[Number(at.dataset.c)] : undefined;
                setMenu({ x: e.clientX, y: e.clientY, cell: col ? { col, v: row[col] } : undefined });
              }}
            >
              {cols.map((c, ci) => {
                const here = cur?.r === vi.index && cur.c === ci;
                if (here && editing) return editBox(c);
                const inR =
                  manyCells &&
                  rect !== null &&
                  vi.index >= rect.r1 &&
                  vi.index <= rect.r2 &&
                  ci >= rect.c1 &&
                  ci <= rect.c2;
                return (
                  <div
                    key={c}
                    data-r={vi.index}
                    data-c={ci}
                    className={
                      cellClass(row[c]) + (here ? " picked" : "") + (inR ? " inrange" : "")
                    }
                    title={
                      editable
                        ? `${cellText(row[c])}

พิมพ์ทับได้เลย หรือกด Enter/F2 เพื่อแก้ (พิมพ์ NULL = ค่าว่าง)`
                        : cellText(row[c])
                    }
                    onMouseDown={(e) => {
                      if (e.button !== 0) return;
                      // กัน browser ไฮไลต์ตัวหนังสือระหว่างลาก แล้วโฟกัสเองเพื่อให้คีย์บอร์ดยังทำงาน
                      e.preventDefault();
                      parent.current?.focus();
                      dragging.current = true;
                      pick(vi.index, ci, e);
                    }}
                    onMouseEnter={() => dragging.current && extendTo(vi.index, ci)}
                    onDoubleClick={() =>
                      editable ? startEdit(vi.index, ci) : onCopy(copyText(row[c]))
                    }
                  >
                    {cellText(row[c])}
                  </div>
                );
              })}
            </div>
          );
        })}
        {manyCells && (
          <div
            className="rangebox"
            style={{
              left: widths.slice(0, rect!.c1).reduce((a, b) => a + b, 0),
              width: widths.slice(rect!.c1, rect!.c2 + 1).reduce((a, b) => a + b, 0),
              top: rect!.r1 * ROW_H,
              height: (rect!.r2 - rect!.r1 + 1) * ROW_H,
            }}
          />
        )}
      </div>
      {ghostRow}
      {gerr && <div className="ghosterr">{gerr}</div>}

      {menu && (
        <>
          <div
            className="ctx-backdrop"
            onMouseDown={() => setMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu(null);
            }}
          />
          <div className="ctxmenu" style={{ left: menu.x, top: menu.y }}>
            {onFilter &&
              menu.cell &&
              (() => {
                const { col, v } = menu.cell;
                const txt = cellText(v);
                const short = txt.length > 28 ? txt.slice(0, 28) + "…" : txt;
                const f = (op: FilterOp) => (onFilter(col, op, v), setMenu(null));
                return (
                  <>
                    <div className="ctxhead">กรองด้วย {col}</div>
                    {v === null || v === undefined ? (
                      <>
                        <button onClick={() => f("null")}>
                          <Funnel size={14} weight="duotone" /> is null
                        </button>
                        <button onClick={() => f("notnull")}>
                          <Funnel size={14} /> is not null
                        </button>
                      </>
                    ) : (
                      <>
                        <button onClick={() => f("eq")}>
                          <Funnel size={14} weight="duotone" /> = {short}
                        </button>
                        <button onClick={() => f("ne")}>
                          <Funnel size={14} /> ≠ {short}
                        </button>
                        <button onClick={() => f("like")}>
                          <Funnel size={14} /> มีคำว่า “{short}”
                        </button>
                        <button onClick={() => f("null")}>
                          <Funnel size={14} /> is null
                        </button>
                      </>
                    )}
                    <div className="ctxsep" />
                  </>
                );
              })()}
            {manyCells && (
              <button onClick={() => (onCopy(rectTsv()), setMenu(null))}>
                <Copy size={14} weight="duotone" /> Copy selection (
                {rect!.r2 - rect!.r1 + 1}×{rect!.c2 - rect!.c1 + 1})
              </button>
            )}
            <button onClick={() => (onCopy(asTsv(picked())), setMenu(null))}>
              <Copy size={14} weight="duotone" /> Copy {sel.size > 1 ? `${sel.size} rows` : "row"}
            </button>
            <button onClick={() => (onCopy(JSON.stringify(picked(), null, 2)), setMenu(null))}>
              <BracketsCurly size={14} weight="duotone" /> Copy as JSON
            </button>
            <button onClick={() => (onExportJson(picked()), setMenu(null))}>
              <DownloadSimple size={14} weight="duotone" /> Export as JSON…
            </button>
          </div>
        </>
      )}

      {headMenu && (
        <>
          <div
            className="ctx-backdrop"
            onMouseDown={() => setHeadMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setHeadMenu(null);
            }}
          />
          <div className="ctxmenu" style={{ left: headMenu.x, top: headMenu.y }}>
            <div className="ctxhead">{headMenu.col}</div>
            {onOrder ? (
              <>
                <button onClick={() => (onOrder(headMenu.col, "asc"), setHeadMenu(null))}>
                  <SortAscending size={14} weight="duotone" /> Order by น้อย → มาก
                </button>
                <button onClick={() => (onOrder(headMenu.col, "desc"), setHeadMenu(null))}>
                  <SortDescending size={14} weight="duotone" /> Order by มาก → น้อย
                </button>
                {serverOrder && (
                  <button onClick={() => (onOrder(headMenu.col, null), setHeadMenu(null))}>
                    <X size={14} /> เอา order by ออก
                  </button>
                )}
              </>
            ) : (
              <div className="ctxnote">order by ใช้ได้กับ SELECT ที่รันจาก editor</div>
            )}
            <div className="ctxsep" />
            <button onClick={() => (onCopy(headMenu.col), setHeadMenu(null))}>
              <Copy size={14} weight="duotone" /> Copy ชื่อคอลัมน์
            </button>
            <button
              onClick={() => (
                onCopy(order.map((i) => copyText(res.rows[i][headMenu.col])).join("\n")), setHeadMenu(null)
              )}
            >
              <Copy size={14} weight="duotone" /> Copy ค่าทั้งคอลัมน์ ({order.length.toLocaleString()} แถว)
            </button>
            <button
              disabled={cols.length <= 1}
              onClick={() => (
                setHidden(new Set([...hidden, headMenu.col])), setCur(null), setMark(null), setHeadMenu(null)
              )}
            >
              <EyeSlash size={14} weight="duotone" /> ซ่อนคอลัมน์นี้
            </button>
            {(hidden.size > 0 || colOrder) && (
              <button onClick={() => (setHidden(new Set()), setColOrder(null), setHeadMenu(null))}>
                <ArrowCounterClockwise size={14} weight="duotone" /> คืนคอลัมน์ทั้งหมดตามเดิม
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
});

/* ---------- app ---------- */

export default function App() {
  const [conns, setConns] = useState<Conn[]>(loadConns);
  const [activeConn, setActiveConn] = useState<string>("");
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const v = localStorage.getItem(THEME_KEY);
      return v === "light" || v === "system" ? v : "dark";
    } catch {
      return "dark";
    }
  });
  const [sysLight, setSysLight] = useState(() => matchMedia("(prefers-color-scheme: light)").matches);
  useEffect(() => {
    const m = matchMedia("(prefers-color-scheme: light)");
    const on = () => setSysLight(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  useEffect(() => {
    if (theme === "system") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* จำไม่ได้ก็ใช้ค่านี้ไปก่อน */
    }
  }, [theme]);
  const isLight = theme === "light" || (theme === "system" && sysLight);
  const [live, setLive] = useState<Record<string, Meta>>({});
  const [connErr, setConnErr] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<TableInfo | null>(null);
  /** โหนดใน sidebar ที่ผู้ใช้กด กาง/หุบ สลับจากค่าตั้งต้น — schema: / grp: / tbl: */
  const [flip, setFlip] = useState<Set<string>>(() => new Set());
  /** เมนู Close options: id แท็บที่ติ๊กไว้ + ตำแหน่งเมนู */
  const [closeSel, setCloseSel] = useState<{ ids: Set<string>; x: number; y: number } | null>(null);
  const [tabs, setTabs] = useState<Tab[]>(BOOT.tabs);
  const [activeTab, setActiveTab] = useState<string>(BOOT.active);
  const [editorH, setEditorH] = useState(230);
  const [hasSel, setHasSel] = useState(false);
  // key ที่ใช้ชี้แถวเดียว ต่อ connection+ตาราง — ถามครั้งเดียวแล้วจำไว้
  const [keys, setKeys] = useState<Record<string, string[] | null>>({});
  const cmRef = useRef<ReactCodeMirrorRef>(null);
  const [toast, setToast] = useState("");
  const [form, setForm] = useState<Conn | null>(null);
  const [props, setProps] = useState<{ table: TableInfo; data: TableProps } | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [restoreFile, setRestoreFile] = useState<string | null>(null);
  const [csvJob, setCsvJob] = useState<CsvJob | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [truncOpen, setTruncOpen] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; msg: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [version, setVersion] = useState("");
  const [update, setUpdate] = useState<Update | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  /** การ์ดแจ้งเวอร์ชันใหม่มุมขวาล่าง — เลขเวอร์ชันที่แจ้ง */
  const [notice, setNotice] = useState<string | null>(null);
  const told = useRef("");
  const [rels, setRels] = useState<Release[] | null>(null);
  const [relErr, setRelErr] = useState("");
  const [gridFilter, setGridFilter] = useState("");
  /* ช่องค้นหาเหนือผลลัพธ์: search = กรองจากที่โหลดมาแล้ว, query = เติม where แล้วรันใหม่ */
  const [findMode, setFindMode] = useState<"search" | "query">(() =>
    localStorage.getItem(FIND_KEY) === "query" ? "query" : "search",
  );
  const [qtext, setQtext] = useState("");
  const [valOpen, setValOpen] = useState(() => localStorage.getItem(VALUE_KEY) === "1");
  /** ส่วน connections กางอยู่ไหม — ตั้งต้นพับไว้ ให้ sidebar เหลือที่ให้รายการตารางยาว ๆ */
  const [connsOpen, setConnsOpen] = useState(() => localStorage.getItem(CONNS_OPEN_KEY) === "1");
  const [cell, setCell] = useState<{ col: string; v: unknown } | null>(null);
  // ประวัติคำสั่งที่เปลี่ยนข้อมูล — อยู่ในเครื่องนี้เท่านั้น ไม่ได้เขียนอะไรลง db
  const [log, setLog] = useState<hist.Entry[]>(hist.load);
  const [logOpen, setLogOpen] = useState(false);
  const [logSel, setLogSel] = useState<string | null>(null);
  const [clearArm, setClearArm] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const tabScroll = useRef<HTMLDivElement>(null);
  // กำลังเปลี่ยนชื่อกลุ่ม connection (from = ชื่อเดิม)
  const [gRename, setGRename] = useState<{ from: string; to: string } | null>(null);
  // กลุ่ม connection ที่พับไว้ — จำข้ามการเปิดแอป
  const [folded, setFolded] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("markdb.folded") || "[]");
    } catch {
      return [];
    }
  });
  useEffect(() => localStorage.setItem("markdb.folded", JSON.stringify(folded)), [folded]);
  // ด่านก่อนรัน: UPDATE/DELETE ไม่มี WHERE หรือแก้ข้อมูลบน PROD — รอผู้ใช้กดยืนยัน
  const [guard, setGuard] = useState<{
    id: string;
    sql: string;
    conn: string;
    noWhere: string[];
    prod: boolean;
    log: boolean;
  } | null>(null);
  // ประวัติ SQL ที่รัน
  const [ranLog, setRanLog] = useState<qh.Ran[]>(qh.load);
  const [qOpen, setQOpen] = useState(false);
  // หน้าต่าง session — เก็บ id ของ connection ที่เปิดดู
  const [sessConn, setSessConn] = useState("");
  const [qSearch, setQSearch] = useState("");
  const [qClear, setQClear] = useState(false);
  const [mode, setMode] = useState<"grid" | "record" | "chart">("grid");
  const [selRows, setSelRows] = useState<number[]>([]);
  const [confirmDel, setConfirmDel] = useState<Record<string, unknown> | null>(null);
  const [stage, setStage] = useState("");
  const [erOpen, setErOpen] = useState(false);
  const [tblMenu, setTblMenu] = useState<{ x: number; y: number; t: TableInfo } | null>(null);
  // คำสั่งที่ลบของจริง — ต้องพิมพ์ชื่อตารางยืนยันก่อนปุ่มถึงจะกดได้
  const [danger, setDanger] = useState<{
    t: TableInfo;
    op: "truncate" | "drop";
    rows: number | null;
  } | null>(null);
  const [cascade, setCascade] = useState(false);
  const [edges, setEdges] = useState<Edge[] | null>(null);
  // คอลัมน์ของตาราง (type/default) ไว้ให้แถวใหม่ท้ายตารางใช้บอกใบ้ — key เดียวกับ keys
  const [tcols, setTcols] = useState<Record<string, ColumnInfo[]>>({});
  const [addRow, setAddRow] = useState<{ cols: ColumnInfo[]; vals: Record<string, string> } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiAsk, setAiAsk] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiErr, setAiErr] = useState("");
  const [ai, setAi] = useState<AiPrefs>(loadAi);
  /** โมเดล Codex ที่ codex CLI ในเครื่องรองรับ — ว่าง = ใช้รายชื่อที่ฝังไว้ */
  const [codexModels, setCodexModels] = useState<{ cli: string; id: string; name: string }[]>([]);
  useEffect(() => {
    invoke<[string, string][]>("ai_models")
      .then((ms) => setCodexModels(ms.map(([id, name]) => ({ cli: "Codex", id, name }))))
      .catch(() => {});
  }, []);
  const aiModels = useMemo(() => {
    const ms = AI_MODELS.filter((m) => m.cli !== "Codex" || !codexModels.length).concat(codexModels);
    // รุ่นที่จำไว้แต่ไม่อยู่ในรายชื่อแล้ว ยังโชว์ไว้ ไม่ให้ select ว่าง
    return ms.some((m) => m.id === ai.model) ? ms : [...ms, { cli: "Codex", id: ai.model, name: ai.model }];
  }, [codexModels, ai.model]);

  const tab = tabs.find((t) => t.id === activeTab) ?? tabs[0];
  const tabConn = tab?.conn || activeConn;
  const connected = !!live[activeConn];
  // ข้อความที่มุมขวาล่าง + แถบวิ่งด้านบน ตอนแอปกำลังทำอะไรอยู่ (ว่าง = ไม่ได้ทำอะไร)
  const working = connecting
    ? `กำลังเชื่อมต่อ ${conns.find((c) => c.id === connecting)?.name ?? ""}…`
    : aiBusy
      ? "AI กำลังเขียน SQL…"
      : tab?.running
      ? "กำลังรัน query…"
      : busy
        ? "กำลังทำงาน…"
        : "";
  // sidebar โชว์ของ connection ที่เลือกอยู่ ส่วน autocomplete ใช้ของ connection ที่แท็บผูกไว้
  const tables = live[activeConn]?.tables ?? [];
  const schema = live[tabConn]?.schema ?? {};

  /* ตารางเป้าหมายอ่านจากตัว query เอง ไม่ผูกกับว่าเปิดแท็บมาแบบไหน — พิมพ์
     select เองในแท็บใหม่ก็แก้ค่าได้ และพอแก้ query ไปชี้ตารางอื่นมันก็ตามไปเอง */
  const tabDialect = conns.find((c) => c.id === tabConn)?.engine;
  const target = useMemo(() => {
    const t = targetTable(tab?.sql ?? "");
    if (!t) return "";
    const q = (x: string) => quoteIdent(x, tabDialect);
    if (t.schema) return `${q(t.schema)}.${q(t.name)}`;
    // ไม่ได้ระบุ schema — หาจากรายชื่อตารางจริงก่อน ค่อย fallback เป็นตัวตั้งต้นของแต่ละชนิด
    const hit = (live[tabConn]?.tables ?? []).filter((x) => x.name === t.name);
    if (hit.length === 1) return qname(hit[0]);
    return tabDialect === "mysql" ? q(t.name) : `${q(tabDialect === "sqlite" ? "main" : "public")}.${q(t.name)}`;
  }, [tab?.sql, live, tabConn, tabDialect]);

  const keyId = target ? `${tabConn}::${target}` : "";
  /* type ของคอลัมน์ในตารางเป้าหมาย จาก meta ที่โหลดไว้แล้วตอนเชื่อมต่อ — ไม่ต้องยิง query เพิ่ม */
  const colTypes = useMemo(() => {
    const m = live[tabConn];
    const t = target && m?.tables.find((x) => qname(x) === target);
    if (!t) return undefined;
    return Object.fromEntries(m.cols.filter(([s, n]) => s === t.schema && n === t.name).map(([, , c, ty]) => [c, ty]));
  }, [live, tabConn, target]);
  const rowKey = keyId ? keys[keyId] : null;

  useEffect(() => {
    if (!keyId || !live[tabConn] || keys[keyId] !== undefined) return;
    let alive = true;
    invoke<string[]>("list_pk", { conn: tabConn, table: target })
      .then((k) => alive && setKeys((m) => ({ ...m, [keyId]: k })))
      .catch(() => alive && setKeys((m) => ({ ...m, [keyId]: [] })));
    return () => {
      alive = false;
    };
  }, [keyId, target, tabConn, live, keys]);

  const missingKeys = (rowKey ?? []).filter((k) => !tab?.res?.columns.includes(k));

  const tabInfo = conns.find((c) => c.id === tabConn);
  const ro = !!tabInfo?.readonly;
  const activeRo = !!conns.find((c) => c.id === activeConn)?.readonly;
  const activeEngine = conns.find((c) => c.id === activeConn)?.engine;
  const editable = !!(tab?.res?.columns.length && rowKey?.length && !missingKeys.length && !ro);

  useEffect(() => {
    if (!editable || !keyId || tcols[keyId] !== undefined) return;
    let alive = true;
    invoke<TableProps>("table_props", { conn: tabConn, table: target })
      .then((d) => alive && setTcols((m) => ({ ...m, [keyId]: d.columns })))
      .catch(() => alive && setTcols((m) => ({ ...m, [keyId]: [] })));
    return () => {
      alive = false;
    };
  }, [editable, keyId, target, tabConn, tcols]);

  const editReason = !tab?.res?.columns.length
    ? ""
    : ro
      ? `${tabInfo?.name} ตั้งเป็นอ่านอย่างเดียว — แก้ข้อมูลไม่ได้`
      : !target
      ? "แก้ค่าได้เฉพาะ select จากตารางเดียว (มี join หรือ subquery จะปิดไว้)"
      : rowKey === undefined
        ? "กำลังตรวจ key ของตาราง…"
        : !rowKey?.length
          ? "ตารางนี้ไม่มี primary key หรือ unique index — แก้ค่าตรง ๆ ไม่ได้"
          : `ใส่ ${missingKeys.join(", ")} ไว้ใน select ด้วยถึงจะแก้ค่าได้`;

  const canAddRow = !!target && !ro;

  useEffect(() => {
    setSelRows([]);
    setGridFilter("");
  }, [tab?.id, tab?.res]);

  useEffect(() => setActiveTab((a) => a || tabs[0].id), [tabs]);
  // แท็บที่เลือก/เพิ่งเปิดอาจอยู่นอกจอ — เลื่อนให้เห็น
  useEffect(() => {
    tabScroll.current?.querySelector(`[data-id="${activeTab}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTab, tabs.length]);
  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
  }, []);
  /* password อยู่ใน Windows Credential Manager — vault = ค่าที่เก็บลงไปแล้ว (null = ยังอ่านตอนเปิดแอปไม่เสร็จ)
     localStorage เก็บ password เฉพาะตัวที่ยังย้ายไม่สำเร็จ ย้ายไม่ได้ก็ยังอยู่ที่เดิม ไม่หาย */
  const vault = useRef<Record<string, string> | null>(null);
  const connsRef = useRef(conns);
  connsRef.current = conns;
  const writeConns = useCallback(() => {
    const v = vault.current;
    localStorage.setItem(
      CONNS_KEY,
      JSON.stringify(
        connsRef.current.map((c) => {
          const out = { ...c };
          for (const [f, sfx] of SECRETS) if (v?.[c.id + sfx] === (c[f] ?? "")) out[f] = "";
          return out;
        }),
      ),
    );
  }, []);
  useEffect(() => {
    (async () => {
      const got: Record<string, string> = {};
      await Promise.all(
        connsRef.current.flatMap((c) =>
          SECRETS.filter(([f]) => !c[f]).map(async ([, sfx]) => {
            const p = await invoke<string | null>("secret_get", { id: c.id + sfx }).catch(() => null);
            got[c.id + sfx] = p ?? "";
          }),
        ),
      );
      vault.current = got;
      setConns((cs) =>
        cs.map((c) => {
          const out = { ...c };
          for (const [f, sfx] of SECRETS) if (!c[f] && got[c.id + sfx]) out[f] = got[c.id + sfx];
          return out;
        }),
      );
    })();
  }, []);
  useEffect(() => {
    writeConns();
    const v = vault.current;
    if (!v) return;
    const want = new Map(conns.flatMap((c) => SECRETS.map(([f, sfx]) => [c.id + sfx, c[f] ?? ""] as const)));
    const changed = [...want].filter(([k, val]) => v[k] !== val);
    const gone = Object.keys(v).filter((k) => !want.has(k));
    if (!changed.length && !gone.length) return;
    Promise.all([
      ...changed.map(([id, pass]) => invoke("secret_set", { id, pass }).then(() => void (v[id] = pass))),
      ...gone.map((id) => invoke("secret_set", { id, pass: "" }).then(() => void delete v[id])),
    ])
      .catch((e) => setToast(`เก็บ password ใน Credential Manager ไม่ได้ — ยังเก็บไว้ในเครื่องแบบเดิม: ${e}`))
      .finally(writeConns);
  }, [conns, writeConns]);

  useEffect(() => {
    const slim = tabs.map((t) => ({
      id: t.id,
      conn: t.conn,
      title: t.title,
      sql: t.sql,
      source: t.source,
    }));
    localStorage.setItem(TABS_KEY, JSON.stringify({ tabs: slim, active: activeTab }));
  }, [tabs, activeTab]);
  // แก้ค่าในฟอร์มเมื่อไร ผลทดสอบเดิมถือว่าใช้ไม่ได้แล้ว
  useEffect(() => setTest(null), [form?.host, form?.port, form?.user, form?.pass, form?.db, form?.ssl, form?.url]);

  useEffect(() => localStorage.setItem(FIND_KEY, findMode), [findMode]);
  useEffect(() => localStorage.setItem(VALUE_KEY, valOpen ? "1" : ""), [valOpen]);
  useEffect(() => localStorage.setItem(CONNS_OPEN_KEY, connsOpen ? "1" : ""), [connsOpen]);
  // สลับแท็บแล้วช่อง Query โชว์ตัวกรองของแท็บนั้น
  useEffect(() => setQtext(tab?.qf?.expr ?? ""), [tab?.id]);

  const say = useCallback((m: string) => {
    setToast(m);
    setTimeout(() => setToast(""), 3000);
  }, []);

  /* Esc ปิดสิ่งที่เปิดอยู่ — modal ที่มีข้อมูลพิมพ์ค้างไม่ปิดตอนคลิกนอกแล้ว
     Esc กับปุ่มกากบาทจึงเป็นทางออก ไล่จากชั้นบนสุดลงล่าง */
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (guard) return setGuard(null);
      if (sessConn) return setSessConn("");
      if (qOpen) return setQOpen(false);
      if (toolsOpen) return setToolsOpen(false);
      if (tblMenu) return setTblMenu(null);
      if (logOpen) return setLogOpen(false);
      if (danger) return setDanger(null);
      if (addRow) return setAddRow(null);
      if (confirmDel) return setConfirmDel(null);
      if (restoreFile) return setRestoreFile(null);
      if (csvJob) return setCsvJob(null);
      if (syncOpen) return busy || setSyncOpen(false);
      if (truncOpen) return busy || setTruncOpen(false);
      if (props) return setProps(null);
      if (exportOpen) return setExportOpen(false);
      if (erOpen) return setErOpen(false);
      if (form) return setForm(null);
      if (updatesOpen && pct === null) setUpdatesOpen(false);
    };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [guard, sessConn, qOpen, toolsOpen, tblMenu, logOpen, danger, addRow, confirmDel, restoreFile, csvJob, syncOpen, truncOpen, busy, props, exportOpen, erOpen, form, updatesOpen, pct]);

  useEffect(() => hist.save(log), [log]);
  useEffect(() => qh.save(ranLog), [ranLog]);
  const [saved, setSaved] = useState<qh.Saved[]>(() => qh.load<qh.Saved>(qh.SAVED_KEY));
  useEffect(() => qh.save(saved, qh.SAVED_KEY), [saved]);
  const [qTab, setQTab] = useState<"ran" | "saved">("ran");

  const patch = useCallback(
    (id: string, p: Partial<Tab>) =>
      setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t))),
    [],
  );

  const loadMeta = useCallback(async (id: string) => {
    // โหลดแยกกัน — อันไหนพัง (สิทธิ์ไม่พอ / external schema) อีกอันยังขึ้น แล้วค่อยแจ้ง error
    const [t, c] = await Promise.allSettled([
      invoke<TableInfo[]>("list_tables", { conn: id }),
      invoke<[string, string, string, string][]>("list_all_columns", { conn: id }),
    ]);
    const dl = connsRef.current.find((x) => x.id === id)?.engine;
    const tbls = (t.status === "fulfilled" ? t.value : []).map((x) => ({
      ...x,
      q: `${quoteIdent(x.schema, dl)}.${quoteIdent(x.name, dl)}`,
    }));
    const cols = c.status === "fulfilled" ? c.value : [];
    const map: Record<string, string[]> = {};
    for (const [s, t, c] of cols) {
      (map[`${s}.${t}`] ??= []).push(c);
      (map[t] ??= []).push(c);
    }
    setLive((l) => ({ ...l, [id]: { tables: tbls, schema: map, cols } }));
    const bad = [t, c].find((x): x is PromiseRejectedResult => x.status === "rejected");
    if (bad) throw bad.reason;
  }, []);

  const refresh = useCallback(async () => {
    try {
      await loadMeta(activeConn);
    } catch (e) {
      say(String(e));
    }
  }, [loadMeta, activeConn, say]);

  const doConnect = useCallback(
    async (c: Conn) => {
      setBusy(true);
      setConnecting(c.id);
      // error ค้างไว้ใต้ชื่อ connection จนกว่าจะลองใหม่ — toast หายใน 3 วิ อ่านไม่ทัน
      const fail = (m: string) => setConnErr((x) => ({ ...x, [c.id]: m }));
      setConnErr(({ [c.id]: _, ...rest }) => rest);
      try {
        const info = await invoke<ConnInfo>("connect", { conn: c.id, url: connUrl(c), readonly: !!c.readonly, ssh: sshArg(c) });
        // ต่อผ่าน SSH ครั้งแรก: จำ host key ไว้ ครั้งต่อไปไม่ตรงจะถูกปฏิเสธ
        if (info.fingerprint && c.ssh && !c.ssh.fingerprint)
          setConns((cs) => cs.map((x) => (x.id === c.id && x.ssh ? { ...x, ssh: { ...x.ssh, fingerprint: info.fingerprint! } } : x)));
        setActiveConn(c.id);
        try {
          await loadMeta(c.id);
        } catch (e) {
          // ต่อติดแล้วแต่อ่านรายการตาราง/คอลัมน์ได้ไม่ครบ — ยังรัน query ได้ อย่านับว่าไม่ได้เชื่อมต่อ
          setLive((l) => (l[c.id] ? l : { ...l, [c.id]: { tables: [], schema: {}, cols: [] } }));
          fail(`เชื่อมต่อได้ แต่โหลดรายการตารางได้ไม่ครบ: ${e}`);
        }
        // เลือกผิดก็ยังใช้ได้ — จำค่าที่ตรวจได้จริงไว้แทน
        if (info.engine !== c.engine) {
          setConns((cs) => cs.map((x) => (x.id === c.id ? { ...x, engine: info.engine } : x)));
          say(`เชื่อมต่อ ${c.name} แล้ว — ตรวจพบว่าเป็น ${info.engine}`);
        } else {
          say(`เชื่อมต่อ ${c.name} แล้ว`);
        }
      } catch (e) {
        fail(String(e));
        say(String(e));
      } finally {
        setBusy(false);
        setConnecting(null);
      }
    },
    [loadMeta, say],
  );

  const dropConn = useCallback(async (id: string) => {
    await invoke("disconnect", { conn: id }).catch(() => {});
    setLive((l) => {
      const rest = { ...l };
      delete rest[id];
      setActiveConn((a) => (a === id ? (Object.keys(rest)[0] ?? "") : a));
      return rest;
    });
  }, []);

  /* ok = ผ่านด่านยืนยันมาแล้ว, log = เก็บลงประวัติ SQL (เฉพาะที่ผู้ใช้กดรันเอง ไม่นับแบ่งหน้า/รีเฟรช) */
  const run = useCallback(
    async (id: string, sqlText: string, connId?: string, opt: { ok?: boolean; log?: boolean } = {}) => {
      // แท็บที่เปิดไว้ก่อนเชื่อมต่อมี conn เป็น "" — ต้องใช้ || ไม่ใช่ ?? ถึงจะตกไปใช้ตัวที่เลือกอยู่
      const c = connId || tabs.find((t) => t.id === id)?.conn || activeConn;
      if (!live[c]) return say("แท็บนี้ยังไม่ได้เชื่อมต่อ");
      if (!sqlText.trim()) return;
      const info = conns.find((x) => x.id === c);
      if (!opt.ok) {
        const rs = statements(sqlText).map(risk);
        const writes = rs.some((r) => r.write);
        if (writes && info?.readonly) return say(`${info.name} ตั้งเป็นอ่านอย่างเดียว — รันคำสั่งที่แก้ข้อมูลไม่ได้`);
        const noWhere = rs.flatMap((r) => (r.noWhere ? [r.noWhere] : []));
        if (noWhere.length || (writes && info?.prod))
          return setGuard({ id, sql: sqlText, conn: c, noWhere, prod: !!info?.prod && writes, log: !!opt.log });
      }
      const at = Date.now();
      const logRan = (x: Partial<qh.Ran>) =>
        opt.log &&
        setRanLog((l) => qh.add(l, { id: uid(), at, conn: c, connName: info?.name ?? "", sql: sqlText.trim(), ...x }));
      patch(id, { running: true, err: undefined, plan: undefined });
      try {
        const res = await invoke<QueryResult>("run_query", { conn: c, sql: sqlText });
        patch(id, { res, running: false, ran: sqlText.trim(), ranAt: Date.now(), failed: undefined, setIdx: undefined });
        logRan({ ms: res.elapsed_ms, rows: res.columns.length ? res.rows.length : res.affected });
        // DELETE ที่พิมพ์เอง: เก็บแถวที่ถูกลบลงประวัติ ย้อนกลับได้เหมือนลบจากตาราง
        const d = res.deleted;
        if (d && res.affected > 0)
          setLog((l) =>
            hist.add(l, {
              id: uid(),
              at: Date.now(),
              conn: c,
              connName: conns.find((x) => x.id === c)?.name ?? "",
              table: d.table,
              kind: "delete",
              sql: sqlText.trim(),
              count: res.affected,
              partial: d.partial,
              rows: d.rows.map((r) =>
                Object.fromEntries(
                  Object.entries(r).map(([k, v]) => [k, v === null || v === undefined ? null : cellText(v)]),
                ),
              ),
            }),
          );
      } catch (e) {
        patch(id, { err: String(e), running: false, res: undefined, failed: sqlText.trim() });
        logRan({ err: String(e) });
      }
    },
    [tabs, live, activeConn, conns, patch, say],
  );

  const openTable = useCallback(
    (t: TableInfo, exec = true) => {
      const src = qname(t);
      const q = `select *\nfrom ${src}\nlimit ${PAGE};`;
      const nt = newTab(activeConn, { title: t.name, sql: q, source: src });
      setTabs((ts) => [...ts, nt]);
      setActiveTab(nt.id);
      if (exec) run(nt.id, q, activeConn);
    },
    [run, activeConn],
  );

  const showProps = useCallback(
    async (t: TableInfo) => {
      try {
        setProps({ table: t, data: await invoke<TableProps>("table_props", { conn: activeConn, table: qname(t) }) });
      } catch (e) {
        say(String(e));
      }
    },
    [activeConn, say],
  );

  /* เปิดฟอร์มเพิ่มแถว — ดึง type/default ของคอลัมน์มาโชว์เป็นคำใบ้ */
  const openAddRow = useCallback(async () => {
    if (!tab || !target) return;
    try {
      const props = await invoke<TableProps>("table_props", { conn: tab.conn, table: target });
      setAddRow({ cols: props.columns, vals: {} });
    } catch (e) {
      say(String(e));
    }
  }, [tab, target, say]);

  const copy = useCallback(
    (txt: string, what: string) => {
      navigator.clipboard?.writeText(txt);
      say(`คัดลอก${what}แล้ว`);
    },
    [say],
  );

  /* สร้าง CREATE TABLE จาก table_props ที่มีอยู่แล้ว — ไม่ต้องเพิ่มคำสั่งฝั่ง Rust */
  const copyDdl = useCallback(
    async (t: TableInfo) => {
      try {
        const d = await invoke<TableProps>("table_props", { conn: activeConn, table: qname(t) });
        const dl = conns.find((c) => c.id === activeConn)?.engine;
        const defs = d.columns.map(
          (c) =>
            `  ${quoteIdent(c.name, dl)} ${c.data_type}` +
            (c.default ? ` DEFAULT ${c.default}` : "") +
            (c.nullable ? "" : " NOT NULL"),
        );
        const pk = d.columns.filter((c) => c.pk).map((c) => quoteIdent(c.name, dl));
        if (pk.length) defs.push(`  PRIMARY KEY (${pk.join(", ")})`);
        copy(`CREATE TABLE ${qname(t)} (\n${defs.join(",\n")}\n);`, " CREATE TABLE");
      } catch (e) {
        say(String(e));
      }
    },
    [activeConn, copy, say],
  );

  const logIt = useCallback(
    (e: Omit<hist.Entry, "id" | "at" | "conn" | "connName">, conn: string) =>
      setLog((l) =>
        hist.add(l, {
          ...e,
          id: uid(),
          at: Date.now(),
          conn,
          connName: conns.find((c) => c.id === conn)?.name ?? conn,
        }),
      ),
    [conns],
  );

  /* ค่าที่หน้าจอถืออยู่ → ข้อความที่ส่งกลับเข้า db ได้ (null ต้องคงเป็น null ไม่ใช่ "null") */
  const asVal = (v: unknown): hist.Val =>
    v === null || v === undefined ? null : cellText(v);

  /* เปิดกล่องยืนยัน แล้วค่อยไปถามจำนวนแถวมาโชว์ว่ากำลังจะลบอะไรไปเท่าไหร่ */
  const askDanger = useCallback(
    async (t: TableInfo, op: "truncate" | "drop") => {
      setCascade(false);
      setDanger({ t, op, rows: null });
      try {
        const d = await invoke<TableProps>("table_props", { conn: activeConn, table: qname(t) });
        setDanger((x) => (x && x.t === t ? { ...x, rows: d.approx_rows } : x));
      } catch {
        /* ไม่ได้ก็ไม่เป็นไร แค่ไม่โชว์จำนวนแถว */
      }
    },
    [activeConn],
  );

  const runDanger = useCallback(async () => {
    if (!danger) return;
    const { t, op } = danger;
    const isView = t.kind === "view";
    const cmd = op === "truncate" ? "truncate" : isView ? "drop_view" : cascade ? "drop_cascade" : "drop";
    setDanger(null);
    setBusy(true);
    try {
      await invoke("table_op", { conn: activeConn, table: qname(t), op: cmd });
      logIt({ kind: op === "truncate" ? "truncate" : "drop", table: qname(t) }, activeConn);
      say(op === "truncate" ? `ล้างข้อมูลใน ${t.name} แล้ว` : `ลบ ${t.name} แล้ว`);
      if (op === "drop" && picked?.name === t.name && picked.schema === t.schema) setPicked(null);
      await refresh();
    } catch (e) {
      say(String(e));
    } finally {
      setBusy(false);
    }
  }, [danger, cascade, activeConn, picked, refresh, say, logIt]);

  /* ย้อนกลับ = ยิงคำสั่งตรงข้ามผ่าน command เดิม จึงยังโดนด่านนับแถว (ต้องโดน 1 แถว)
     เหมือนการแก้ปกติ ถ้าแถวนั้นถูกคนอื่นแก้ไปแล้วจะ error แทนที่จะเขียนทับมั่ว */
  const revert = useCallback(
    async (e: hist.Entry) => {
      const plan = hist.revertPlan(e);
      if ("reason" in plan) return say(plan.reason);
      setBusy(true);
      try {
        await invoke(plan.cmd, { conn: e.conn, ...plan.args });
        const back = hist.reverseOf(e, uid(), Date.now());
        setLog((l) => {
          const marked = l.map((x) => (x.id === e.id ? { ...x, undone: true } : x));
          return back ? hist.add(marked, back) : marked;
        });
        setLogSel(null);
        say("ย้อนกลับแล้ว");
        // รีเฟรชผลลัพธ์บนจอ — รันซ้ำเฉพาะ SELECT ที่เพิ่งรัน ไม่ใช่ทั้ง editor
        // (ถ้า editor ยังมี DELETE ที่เพิ่งย้อนอยู่ จะกลายเป็นลบซ้ำทันที)
        if (tab && tab.conn === e.conn && tab.ran && isSelect(tab.ran)) run(tab.id, tab.ran);
      } catch (err) {
        say(String(err));
      } finally {
        setBusy(false);
      }
    },
    [tab, run, say],
  );

  const openEr = useCallback(async () => {
    setErOpen(true);
    setEdges(null);
    try {
      setEdges(await invoke<Edge[]>("er_edges", { conn: activeConn }));
    } catch (e) {
      setErOpen(false);
      say(String(e));
    }
  }, [activeConn, say]);

  const pkKeys = useCallback(
    (row: Record<string, unknown>) =>
      (rowKey ?? []).map((k) => ({
        column: k,
        value: row[k] === null || row[k] === undefined ? null : cellText(row[k]),
      })),
    [rowKey],
  );

  const doDelete = useCallback(async () => {
    if (!confirmDel || !tab || !target) return;
    const keys = pkKeys(confirmDel);
    setConfirmDel(null);
    try {
      // delete_row คืนทั้งแถวที่ลบไป (ทุกคอลัมน์ในตาราง) มาให้เก็บลงประวัติ
      // อ่านไม่ได้ค่อยถอยไปใช้เท่าที่ผลลัพธ์บนจอมี
      const full = await invoke<Record<string, unknown> | null>("delete_row", {
        conn: tab.conn,
        table: target,
        keys,
      });
      const row: Record<string, hist.Val> = {};
      for (const [c, v] of Object.entries(full ?? confirmDel)) row[c] = asVal(v);
      logIt({ kind: "delete", table: target, row, keys, partial: !full }, tab.conn);
      say("ลบแถวแล้ว");
      setSelRows([]);
      if (tab.ran && isSelect(tab.ran)) run(tab.id, tab.ran);
    } catch (e) {
      say(String(e));
    }
  }, [confirmDel, tab, target, pkKeys, run, say, logIt]);

  const editCell = useCallback(
    async (rowIndex: number, column: string, value: string | null) => {
      if (!tab?.res || !target || !rowKey?.length) return;
      const row = tab.res.rows[rowIndex];
      const keys = pkKeys(row);
      const before = asVal(row[column]);
      try {
        await invoke("update_cell", { conn: tab.conn, table: target, column, value, keys });
        logIt({ kind: "update", table: target, column, before, after: value, keys }, tab.conn);
        const rows = tab.res.rows.slice();
        rows[rowIndex] = { ...row, [column]: value };
        patch(tab.id, { res: { ...tab.res, rows } });
        say(`อัปเดต ${column} แล้ว`);
      } catch (e) {
        say(String(e));
      }
    },
    [tab, target, rowKey, patch, pkKeys, say, logIt],
  );

  /* แถวใหม่ท้ายตาราง: insert แล้วต่อท้ายผลลัพธ์บนจอเลย ไม่รัน query ใหม่
     (มี limit/order by อยู่ แถวที่เพิ่งเพิ่มอาจไปอยู่หน้าอื่นจนดูเหมือนหาย) */
  const insertNew = useCallback(
    async (batch: Record<string, string>[]) => {
      if (!tab || !target) return;
      const rowsIn = batch.map((vals) =>
        Object.entries(vals)
          .filter(([, v]) => v !== "")
          .map(([column, v]) => ({ column, value: v.toUpperCase() === "NULL" ? null : v })),
      );
      const typed = (r: { column: string; value: string | null }[]) =>
        Object.fromEntries(r.map((v) => [v.column, v.value])) as Record<string, unknown>;
      // Postgres คืนแถวที่บันทึกจริง (id/uuid ที่ DB สร้าง) — Redshift คืนว่าง ใช้ค่าที่พิมพ์แทน
      let saved: Record<string, unknown>[];
      if (rowsIn.length === 1) {
        const one = await invoke<Record<string, unknown> | null>("insert_row", {
          conn: tab.conn,
          table: target,
          values: rowsIn[0],
        });
        saved = [one ?? typed(rowsIn[0])];
      } else {
        const got = await invoke<Record<string, unknown>[]>("insert_rows", { conn: tab.conn, table: target, rows: rowsIn });
        saved = got.length ? got : rowsIn.map(typed);
      }
      const flat = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, asVal(v)]));
      logIt(
        saved.length === 1
          ? { kind: "insert", table: target, keys: pkKeys(saved[0]), row: flat(saved[0]) }
          : { kind: "insert", table: target, keyList: saved.map(pkKeys), rows: saved.map(flat), count: saved.length },
        tab.conn,
      );
      setTabs((ts) =>
        ts.map((t) => (t.id === tab.id && t.res ? { ...t, res: { ...t.res, rows: [...t.res.rows, ...saved] } } : t)),
      );
      say(saved.length === 1 ? "เพิ่มแถวแล้ว" : `เพิ่ม ${saved.length} แถวแล้ว — ย้อนได้ใน History`);
    },
    [tab, target, pkKeys, logIt, say],
  );

  /* วางจาก Excel ทับ cell ที่คลุม — แก้ทุกช่องใน transaction เดียว พังช่องเดียวยกเลิกหมด ย้อนได้ทั้งชุด */
  const pasteInto = useCallback(
    async (changes: { ri: number; col: string; value: string | null }[], cut: number) => {
      if (!tab?.res || !target || !rowKey?.length) return;
      const rows = tab.res.rows;
      const real = changes
        .filter((c) => asVal(rows[c.ri][c.col]) !== c.value)
        // แก้คอลัมน์ key ทีหลังสุด ไม่งั้นช่องอื่นในแถวเดียวกันหาแถวไม่เจอ
        .sort((a, b) => Number(rowKey.includes(a.col)) - Number(rowKey.includes(b.col)));
      if (!real.length) return say(cut ? "ส่วนที่วางเกินขอบตารางทั้งหมด" : "ค่าเหมือนเดิม ไม่มีอะไรเปลี่ยน");
      const cells = real.map((c) => ({
        keys: pkKeys(rows[c.ri]),
        column: c.col,
        before: asVal(rows[c.ri][c.col]),
        after: c.value,
      }));
      try {
        await invoke("update_cells", {
          conn: tab.conn,
          table: target,
          changes: cells.map((c) => ({ keys: c.keys, column: c.column, value: c.after })),
        });
        logIt(
          cells.length === 1
            ? { kind: "update", table: target, ...cells[0] }
            : { kind: "update", table: target, cells, column: [...new Set(cells.map((c) => c.column))].join(", ") },
          tab.conn,
        );
        const next = rows.slice();
        for (const c of real) next[c.ri] = { ...next[c.ri], [c.col]: c.value };
        setTabs((ts) => ts.map((t) => (t.id === tab.id && t.res ? { ...t, res: { ...t.res, rows: next } } : t)));
        say(`วาง ${cells.length} ช่องแล้ว${cut ? ` (เกินขอบตาราง ${cut} ช่อง ตัดทิ้ง)` : ""} — ย้อนได้ใน History`);
      } catch (e) {
        say(String(e));
      }
    },
    [tab, target, rowKey, pkKeys, logIt, say],
  );

  /* ฟอร์ม Add row — ส่งเฉพาะช่องที่กรอกจริง ที่เหลือปล่อยให้ DEFAULT ของตารางทำงาน */
  const saveNewRow = useCallback(async () => {
    if (!addRow) return;
    try {
      await insertNew([addRow.vals]);
      setAddRow(null);
    } catch (e) {
      say(String(e));
    }
  }, [addRow, insertNew, say]);

  const addTab = useCallback(() => {
    const nt = newTab(activeConn);
    setTabs((ts) => [...ts, nt]);
    setActiveTab(nt.id);
  }, [activeConn]);

  const closeTab = useCallback((id: string) => {
    setTabs((ts) => {
      const left = ts.filter((t) => t.id !== id);
      const next = left.length ? left : [newTab("")];
      setActiveTab((a) => (a === id ? next[next.length - 1].id : a));
      return next;
    });
  }, []);

  const closeAll = useCallback(() => {
    const nt = newTab(activeConn);
    setTabs([nt]);
    setActiveTab(nt.id);
  }, [activeConn]);

  /* ปิดหลายแท็บทีเดียวจากเมนู Close options — ปิดหมดก็เหลือแท็บว่างไว้หนึ่งอันเหมือน Close all */
  const closeTabs = useCallback(
    (ids: Set<string>) => {
      setTabs((ts) => {
        const left = ts.filter((t) => !ids.has(t.id));
        const next = left.length ? left : [newTab(activeConn)];
        setActiveTab((a) => (next.some((t) => t.id === a) ? a : next[next.length - 1].id));
        return next;
      });
    },
    [activeConn],
  );

  /* แชร์รายการ connection ให้คนในทีม — ไฟล์ไม่มี password, คนรับใส่เอง */
  const exportConns = useCallback(async () => {
    const path = await save({ defaultPath: "markdb-connections.json", filters: [{ name: "JSON", extensions: ["json"] }] });
    if (!path) return;
    try {
      await invoke("export_json", { path, rows: toFile(conns) });
      say(`export ${conns.length} connection (ไม่มี password) → ${path}`);
    } catch (e) {
      say(String(e));
    }
  }, [conns, say]);

  const importConns = useCallback(async () => {
    const path = await open({ filters: [{ name: "JSON", extensions: ["json"] }] });
    if (typeof path !== "string") return;
    try {
      const { add, skipped } = fromFile(await invoke<string>("read_text", { path }), conns, BLANK, uid);
      setConns((cs) => [...cs, ...add]);
      say(`เพิ่ม ${add.length} connection${skipped ? ` · ข้ามที่มีอยู่แล้ว ${skipped}` : ""} — ใส่ password ก่อนเชื่อมต่อ`);
    } catch (e) {
      say(String(e));
    }
  }, [conns, say]);

  const exportAs = useCallback(
    async (kind: "csv" | "sql" | "json" | "xlsx", only?: Record<string, unknown>[]) => {
      const rows = only ?? tab?.res?.rows;
      if (!tab?.res || !rows?.length) return say("ไม่มีผลลัพธ์ให้ export");
      const path = await save({
        defaultPath: `${tab.title}.${kind}`,
        filters: [{ name: kind.toUpperCase(), extensions: [kind] }],
      });
      if (!path) return;
      try {
        const n = await invoke<number>(`export_${kind}`, {
          path,
          table: tab.source ?? tab.title,
          columns: tab.res.columns,
          rows,
        });
        say(`export ${n} แถว → ${path}`);
      } catch (e) {
        say(String(e));
      }
    },
    [tab, say],
  );

  /* เจอเวอร์ชันใหม่: ติ้งติ่ง + การ์ดมุมขวาล่าง — เวอร์ชันละครั้ง ไม่ดังซ้ำทุกรอบที่เช็ค */
  const announce = useCallback((u: Update) => {
    setUpdate(u);
    if (told.current === u.version) return;
    told.current = u.version;
    setNotice(u.version);
    chime();
  }, []);

  /* เช็คอัปเดตตอนเปิดแอป — เงียบไว้ถ้าเช็คไม่ได้ (ออฟไลน์/ยังไม่มี release) */
  const checkUpdate = useCallback(
    async (loud = false) => {
      try {
        const u = await check();
        setUpdate(u ?? null);
        if (u) announce(u);
        else if (loud) say(`ใช้เวอร์ชันล่าสุดอยู่แล้ว (${version})`);
      } catch (e) {
        if (loud) say(String(e));
      }
    },
    [version, say, announce],
  );

  /* ประวัติแต่ละเวอร์ชันดึงสดจาก GitHub Releases — ไม่ต้องฝัง changelog ไว้ในแอป
     เขียน release notes ที่ GitHub ที่เดียว แอปทุกเครื่องเห็นตรงกันทันที */
  const loadReleases = useCallback(async () => {
    setRels(null);
    setRelErr("");
    try {
      const r = await fetch(RELEASES_API);
      if (!r.ok) throw new Error(`GitHub ตอบกลับ ${r.status}`);
      setRels(await r.json());
    } catch (e) {
      setRelErr(String(e));
    }
  }, []);

  const openUpdates = useCallback(() => {
    setUpdatesOpen(true);
    loadReleases();
    checkUpdate();
  }, [loadReleases, checkUpdate]);

  useEffect(() => {
    checkUpdate();
    // เปิดแอปทิ้งไว้ทั้งวันก็รู้ภายใน 10 นาทีหลังปล่อยเวอร์ชันใหม่ — ไฟล์ latest.json เล็กมาก เช็คถี่ได้
    // แจ้งด้วยการ์ดมุมจอ ไม่เด้งหน้าต่างทับงานที่ทำอยู่
    const t = setInterval(() => {
      check()
        .then((u) => u && announce(u))
        .catch(() => {});
    }, 10 * 60 * 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const installUpdate = useCallback(async () => {
    if (!update) return;
    let total = 0;
    let got = 0;
    setPct(0);
    setStage("กำลังเริ่มดาวน์โหลด…");
    try {
      await update.downloadAndInstall((e) => {
        if (e.event === "Started") {
          total = e.data.contentLength ?? 0;
          setStage("กำลังดาวน์โหลด");
        } else if (e.event === "Progress") {
          got += e.data.chunkLength;
          setPct(total ? Math.round((got / total) * 100) : null);
          setStage(`กำลังดาวน์โหลด ${mb(got)}${total ? ` / ${mb(total)}` : ""} MB`);
        } else if (e.event === "Finished") {
          setPct(100);
          setStage("กำลังติดตั้ง…");
        }
      });
      setStage("กำลังรีสตาร์ท…");
      await relaunch();
    } catch (e) {
      setPct(null);
      setStage("");
      setUpdate(null);
      say(String(e));
    }
  }, [update, say]);

  const testConn = useCallback(async (c: Conn) => {
    setTesting(true);
    setTest(null);
    try {
      const info = await invoke<ConnInfo>("test_connection", { url: connUrl(c), ssh: sshArg(c) });
      setTest({
        ok: true,
        msg: `${info.engine} · ${info.version.split(" on ")[0]}${info.fingerprint ? ` · ผ่าน SSH (${info.fingerprint})` : ""}`,
      });
    } catch (e) {
      setTest({ ok: false, msg: String(e) });
    } finally {
      setTesting(false);
    }
  }, []);

  const backup = useCallback(async () => {
    if (!connected) return say("ยังไม่ได้เชื่อมต่อ");
    const name = conns.find((c) => c.id === activeConn)?.name ?? "database";
    const path = await save({
      defaultPath: `${name}-backup.sql`,
      filters: [{ name: "SQL", extensions: ["sql"] }],
    });
    if (!path) return;
    setBusy(true);
    say("กำลัง backup… ตารางใหญ่อาจใช้เวลาสักครู่");
    try {
      say(`backup เสร็จ — ${await invoke<string>("backup_database", { conn: activeConn, path })}`);
    } catch (e) {
      say(String(e));
    } finally {
      setBusy(false);
    }
  }, [connected, conns, activeConn, say]);

  const pickRestore = useCallback(async () => {
    if (!connected) return say("ยังไม่ได้เชื่อมต่อ");
    const path = await open({ multiple: false, filters: [{ name: "SQL", extensions: ["sql"] }] });
    if (typeof path === "string") setRestoreFile(path);
  }, [connected, say]);

  const doRestore = useCallback(async () => {
    if (!restoreFile) return;
    setRestoreFile(null);
    setBusy(true);
    say("กำลัง restore…");
    try {
      await invoke("import_sql", { conn: activeConn, path: restoreFile });
      say("restore สำเร็จ");
      refresh();
    } catch (e) {
      say(String(e));
    } finally {
      setBusy(false);
    }
  }, [restoreFile, activeConn, refresh, say]);

  const importFile = useCallback(async () => {
    if (!connected) return say("ยังไม่ได้เชื่อมต่อ");
    const path = await open({
      multiple: false,
      filters: [{ name: "CSV / SQL", extensions: ["csv", "sql"] }],
    });
    if (typeof path !== "string") return;
    setBusy(true);
    try {
      if (path.toLowerCase().endsWith(".sql")) {
        await invoke("import_sql", { conn: activeConn, path });
        say("รันไฟล์ SQL เรียบร้อย");
        refresh();
      } else if (!picked) {
        say("เลือกตารางปลายทางในแถบซ้ายก่อน");
      } else {
        const [head, tp] = await Promise.all([
          invoke<CsvHead>("csv_head", { path }),
          invoke<TableProps>("table_props", { conn: activeConn, table: qname(picked) }),
        ]);
        setCsvJob({
          path,
          table: picked,
          head,
          tcols: tp.columns,
          mode: "insert",
          keys: tp.columns.filter((c) => c.pk && head.columns.includes(c.name)).map((c) => c.name),
          cols: [],
        });
      }
    } catch (e) {
      say(String(e));
    } finally {
      setBusy(false);
    }
  }, [connected, activeConn, picked, refresh, say]);

  const runCsv = useCallback(async () => {
    if (!csvJob) return;
    const { path, table, keys, cols } = csvJob;
    setBusy(true);
    try {
      if (csvJob.mode === "insert") {
        const n = await invoke<number>("import_csv", { conn: activeConn, path, table: qname(table) });
        setCsvJob(null);
        say(`นำเข้า ${n} แถว → ${table.name}`);
      } else {
        const done = await invoke<CsvJob["done"]>("update_csv", {
          conn: activeConn,
          path,
          table: qname(table),
          keys,
          cols,
        });
        setCsvJob({ ...csvJob, done });
      }
    } catch (e) {
      setCsvJob({ ...csvJob, err: String(e) });
    } finally {
      setBusy(false);
    }
  }, [csvJob, activeConn, say]);

  useEffect(() => {
    try {
      localStorage.setItem(AI_KEY, JSON.stringify(ai));
    } catch {
      /* เก็บไม่ได้ก็ใช้ค่าเดิมต่อ */
    }
  }, [ai]);

  /* AI เขียน SQL แล้วพิมพ์ทับ editor ของแท็บนี้ทีละก้อน — ไม่รันให้ ผู้ใช้อ่านแล้วกด Run เอง
     ส่งโครงสร้าง DB (ไม่มีข้อมูลในตาราง) + SQL ที่อยู่ใน editor ไปด้วย จะได้สั่งแก้ต่อได้ */
  /* focus = แก้เฉพาะคำสั่งนี้ใน editor (ปุ่มให้ AI แก้ error) ส่วนอื่นใน editor ไม่แตะ */
  const aiWrite = useCallback(async (ask: string, focus?: string) => {
    if (!tab || !ask || aiBusy) return false;
    // แท็บที่เปิดไว้ก่อนเชื่อมต่อยังไม่ผูก connection — ใช้ตัวที่เลือกอยู่แทน
    const connId = tab.conn || activeConn;
    const meta = live[connId];
    const engine = conns.find((c) => c.id === connId)?.engine ?? "postgres";
    const before = tab.sql;
    const prompt = [
      meta
        ? `Database schema (${meta.tables.length} tables, one per line as schema.table(column type, ...)):\n${schemaText(meta)}`
        : "No database is connected, so the schema is unknown.",
      before.trim() && !focus ? `SQL currently in the editor:\n${before}` : "",
      `Request: ${ask}`,
    ]
      .filter(Boolean)
      .join("\n\n");

    setAiBusy(true);
    setAiErr("");
    let raw = "";
    const only = !!focus && before.includes(focus);
    const put = (x: string) => (only ? before.replace(focus!, () => x.trim()) : x);
    const unlisten = await listen<string>("ai-delta", (e) => {
      raw += e.payload;
      patch(tab.id, { sql: put(tidySql(raw)) });
    });
    try {
      const sql = await invoke<string>("ai_sql", {
        system: aiSystem(engine),
        prompt,
        model: ai.model,
        effort: ai.effort,
      });
      patch(tab.id, { sql: only ? put(tidySql(sql)) : tidySql(sql).trimEnd() + "\n" });
      return true;
    } catch (e) {
      // หยุดกลางคัน / error: ครึ่ง ๆ กลาง ๆ ใช้ไม่ได้ คืน SQL เดิม
      patch(tab.id, { sql: before });
      setAiErr(String(e));
    } finally {
      unlisten();
      setAiBusy(false);
    }
    return false;
  }, [aiBusy, tab, activeConn, live, conns, ai, patch]);

  const genSql = useCallback(async () => {
    if (await aiWrite(aiAsk.trim())) setAiAsk("");
  }, [aiWrite, aiAsk]);

  /* รันแล้ว error → ให้ AI แก้เฉพาะคำสั่งที่พัง เขียนทับลง editor ให้ดูก่อน ไม่รันเอง */
  const fixSql = useCallback(() => {
    if (!tab?.failed || !tab.err) return;
    setAiOpen(true);
    aiWrite(
      `The statement below failed on the database.\n\nError:\n${tab.err}\n\nStatement:\n${tab.failed}\n\n` +
        `Return only the corrected statement, not other SQL. Start with one short "--" comment in Thai saying what was wrong and what you changed.`,
      tab.failed,
    );
  }, [tab, aiWrite]);

  /* ลากคลุมไว้ = รันเฉพาะที่คลุม, ไม่ได้คลุม = รันเฉพาะคำสั่งที่เคอร์เซอร์อยู่ */
  const formatRef = useRef(() => {});
  const explainRef = useRef(() => {});

  /* แผนการรันของคำสั่งที่เคอร์เซอร์อยู่ (หรือที่ลากคลุม) — analyze ใช้คำสั่งเดิมที่ explain ไว้ */
  const explainNow = async (analyze = false) => {
    if (!tab) return;
    const st = cmRef.current?.view?.state;
    const sql =
      analyze && tab.plan
        ? tab.plan.sql
        : st
          ? st.sliceDoc(st.selection.main.from, st.selection.main.to).trim() || stmtAt(st.doc.toString(), st.selection.main.head)
          : tab.sql;
    const c = tab.conn || activeConn;
    if (!live[c]) return say("แท็บนี้ยังไม่ได้เชื่อมต่อ");
    if (!sql.trim()) return;
    patch(tab.id, { running: true, err: undefined });
    try {
      const r = await invoke<{ format: Plan["format"]; text: string }>("explain", { sql, analyze, conn: c });
      patch(tab.id, { running: false, plan: { ...r, analyzed: analyze, sql } });
    } catch (e) {
      patch(tab.id, { running: false, err: String(e), plan: undefined });
    }
  };
  explainRef.current = () => explainNow(false);
  /* จัดรูป SQL: ลากคลุมไว้ = เฉพาะที่คลุม, ไม่ได้คลุม = ทั้ง editor (Shift+Alt+F) */
  const formatNow = () => {
    const view = cmRef.current?.view;
    if (!view || !tab) return;
    const sel = view.state.selection.main;
    const from = sel.empty ? 0 : sel.from;
    const to = sel.empty ? view.state.doc.length : sel.to;
    const text = view.state.sliceDoc(from, to);
    if (!text.trim()) return;
    try {
      const out = formatSql(text, conns.find((c) => c.id === (tab.conn || activeConn))?.engine);
      view.dispatch({ changes: { from, to, insert: out } });
    } catch (e) {
      say(`จัดรูปไม่ได้ — SQL อาจยังไม่ครบ: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
    }
  };
  formatRef.current = formatNow;

  const runNow = useCallback(() => {
    if (!tab) return;
    const st = cmRef.current?.view?.state;
    if (!st) return run(tab.id, tab.sql, undefined, { log: true });
    const { from, to, head } = st.selection.main;
    const sel = st.sliceDoc(from, to).trim();
    run(tab.id, sel || stmtAt(st.doc.toString(), head), undefined, { log: true });
  }, [tab, run]);

  const runRef = useRef(runNow);
  runRef.current = runNow;

  /* keyboard: Ctrl+Enter รัน, Ctrl+N แท็บใหม่ */
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      // CodeMirror จัดการไปแล้ว (โฟกัสอยู่ในตัวแก้ไข) — ไม่ต้องรันซ้ำ
      if (e.defaultPrevented) return;
      if (e.shiftKey && e.altKey && e.code === "KeyF") {
        e.preventDefault();
        formatRef.current();
        return;
      }
      if (!(e.ctrlKey || e.metaKey)) return;
      // Ctrl+S ถูกจัดการที่ input ของ cell แล้ว — กันไม่ให้ webview เด้ง save page
      if (e.key.toLowerCase() === "s") {
        e.preventDefault();
        starRef.current();
      } else if (e.key === "Enter") {
        e.preventDefault();
        runNow();
      } else if (e.key.toLowerCase() === "n") {
        e.preventDefault();
        addTab();
      } else if (e.key.toLowerCase() === "e") {
        e.preventDefault();
        explainRef.current();
      } else if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        setAiOpen(true);
      } else if (e.key.toLowerCase() === "h") {
        e.preventDefault();
        setQSearch("");
        setQClear(false);
        setQOpen(true);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [runNow, addTab]);
  const starRef = useRef(() => {});

  const startDrag = (e: React.MouseEvent) => {
    const y0 = e.clientY;
    const h0 = editorH;
    const move = (ev: MouseEvent) =>
      setEditorH(Math.min(window.innerHeight - 220, Math.max(90, h0 + ev.clientY - y0)));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? tables.filter((t) => t.name.toLowerCase().includes(f)) : tables;
  }, [tables, filter]);

  /* sidebar แบบต้นไม้: schema → Tables / Views / Foreign → ตาราง → คอลัมน์ */
  const tree = useMemo(() => {
    const by = new Map<string, Record<string, TableInfo[]>>();
    for (const t of shown) {
      const g = by.get(t.schema) ?? {};
      (g[t.kind] ??= []).push(t);
      by.set(t.schema, g);
    }
    return [...by];
  }, [shown]);
  // ค่าตั้งต้น: มี schema เดียวกางให้เลย, กลุ่ม Tables กางไว้, ตอนค้นหากางทุกชั้นให้เห็นผล
  const isOpen = (key: string, def: boolean) => (filter.trim() && !key.startsWith("tbl:")) || def !== flip.has(key);
  const toggle = (key: string) =>
    setFlip((o) => {
      const n = new Set(o);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const ctx = tableInQuery(tab?.sql ?? "");
  const cmExt = useMemo(() => {
    const support = sqlLang({
      dialect: PostgreSQL,
      schema,
      defaultSchema: ctx.schema ?? "public",
      defaultTable: ctx.table,
      upperCaseKeywords: true,
    });
    const src = ctx.table ? `"${ctx.schema ?? "public"}"."${ctx.table}"` : "";

    // ค่าจริงจาก DB ตอนพิมพ์ในเครื่องหมายคำพูดหลัง = / like / in (
    const values = async (c: CompletionContext) => {
      if (!src) return null;
      const m = VALUE_RE.exec(c.state.doc.sliceString(Math.max(0, c.pos - 200), c.pos));
      if (!m) return null;
      try {
        const vals = await invoke<string[]>("column_values", {
          conn: tabConn,
          table: src,
          column: m[1],
          prefix: m[2],
        });
        if (!vals.length) return null;
        // ไม่ใส่ validFor: ให้ยิงถาม DB ใหม่ทุกตัวอักษร ไม่ใช่กรองเฉพาะชุดแรกที่ได้มา
        return {
          from: c.pos - m[2].length,
          options: vals.map((v) => ({ label: v, type: "text" })),
        };
      } catch {
        return null;
      }
    };

    return [
      support,
      stmtHighlight,
      support.language.data.of({ autocomplete: values }),
      autocompletion({ defaultKeymap: false }),
      // ต้องแย่ง Ctrl+Enter จาก keymap ของ CodeMirror ไม่งั้นมันแทรกบรรทัดใหม่ก่อนแล้วค่อยรัน
      Prec.highest(
        keymap.of([
          {
            key: "Mod-Enter",
            run: () => {
              runRef.current();
              return true;
            },
          },
        ]),
      ),
      completionKeys,
    ];
  }, [schema, ctx.schema, ctx.table, tabConn]);

  const openHistory = () => {
    setClearArm(false);
    setLogSel(null);
    setLogOpen(true);
  };
  const hasUndo = log.some((e) => !e.undone && e.kind !== "drop" && e.kind !== "truncate");

  /* แบ่งหน้า / order by: แก้ส่วนท้ายของคำสั่งที่เพิ่งรัน เขียนกลับลง editor ให้เห็นว่ารันอะไร แล้วรันใหม่ */
  const tail = tab?.res?.columns.length && !tab.res.sets?.length && tab.ran && isSelect(tab.ran) ? parseTail(tab.ran) : null;
  const rerunSql = (next: string | null) => {
    if (!tab?.ran || !next) return;
    const ran = tab.ran;
    if (tab.sql.includes(ran)) patch(tab.id, { sql: tab.sql.replace(ran, () => next) });
    run(tab.id, next);
  };
  const rerunTail = (change: Parameters<typeof withTail>[1]) => tab?.ran && rerunSql(withTail(tab.ran, change));
  /* คลิกขวา cell → กรอง: เติมเงื่อนไขเข้า where ของคำสั่งที่เพิ่งรัน แล้วรันใหม่ */
  const filterBy = (col: string, op: FilterOp, v: unknown) =>
    tab?.ran && rerunSql(addWhere(tab.ran, filterCond(col, op, v, tabDialect)));
  /* ช่อง Query: เติม where จากที่พิมพ์ (เช่น key = '123') แล้วรันใหม่
     เริ่มจาก SQL ก่อนกรองทุกครั้ง พิมพ์ใหม่จึงแทนตัวกรองเดิม ไม่ซ้อน and ไปเรื่อย ๆ
     รอบก่อน error ก็ยังรู้ base เพราะเทียบกับ failed ด้วย */
  const qfLive = !!tab?.qf && (tab.ran === tab.qf.sql || tab.failed === tab.qf.sql);
  const canWhere = !!tail || (qfLive && !!tab?.err);
  const applyWhere = (input: string) => {
    if (!tab) return;
    const base = qfLive ? tab.qf!.base : tab.ran;
    if (!base) return;
    const expr = input.trim();
    const next = expr ? addWhere(base, `(${expr})`) : base;
    if (!next) return say("คำสั่งนี้เติม where ไม่ได้");
    // รอบก่อน error ใน editor จะเป็นตัวที่ error — แทนตัวนั้น ไม่งั้นแทนตัวที่รันสำเร็จ
    const shown = [tab.failed, tab.ran].find((x) => x && tab.sql.includes(x));
    patch(tab.id, {
      qf: expr ? { base, sql: next.trim(), expr } : undefined,
      ...(shown ? { sql: tab.sql.replace(shown, () => next) } : {}),
    });
    run(tab.id, next);
  };

  /* ดาวจาก editor — เก็บทั้ง editor ของแท็บนี้ (Ctrl+S) */
  const starNow = () => {
    const sql = tab?.sql.trim();
    if (!tab || !sql) return say("editor ว่าง — ไม่มีอะไรให้บันทึก");
    const conn = tab.conn || activeConn;
    if (qh.isSaved(saved, { conn, sql })) return say("query นี้บันทึกไว้แล้ว — ดูได้ที่ SQL ที่รัน → บันทึกไว้");
    setSaved((sv) => qh.toggleSaved(sv, { id: uid(), at: Date.now(), conn, connName: conns.find((c) => c.id === conn)?.name ?? "", sql }));
    say("บันทึก query แล้ว (Ctrl+H → บันทึกไว้)");
  };
  starRef.current = starNow;
  const tabSaved = !!tab?.sql.trim() && qh.isSaved(saved, { conn: tab.conn || activeConn, sql: tab.sql.trim() });

  const openRan = (r: qh.Ran, fresh: boolean) => {
    setQOpen(false);
    if (fresh || !tab) {
      const nt = newTab(live[r.conn] ? r.conn : activeConn, { title: "SQL", sql: r.sql });
      setTabs((ts) => [...ts, nt]);
      setActiveTab(nt.id);
    } else patch(tab.id, { sql: r.sql });
  };
  const orderBy = (col: string, dir: "asc" | "desc" | null) =>
    rerunTail({ order: dir ? `${quoteIdent(col, tabDialect)} ${dir}` : null, offset: null });

  // เมนูเครื่องมือมุมซ้ายล่าง — ปุ่มใหม่ในอนาคตเพิ่มในรายการนี้ที่เดียว
  const tools = [
    { label: "Import", hint: "นำเข้า CSV / รันไฟล์ SQL", icon: UploadSimple, run: importFile, off: !connected || activeRo },
    { label: "Export", hint: "ส่งออกผลลัพธ์บนจอ", icon: DownloadSimple, run: () => setExportOpen(true), off: !tab?.res },
    { label: "History", hint: "ประวัติแก้ไข / ลบ — ย้อนกลับได้", icon: ClockCounterClockwise, run: openHistory, off: false, dot: hasUndo },
    {
      label: "SQL ที่รัน",
      hint: "ประวัติ query — ค้นหาแล้วเปิดซ้ำได้ (Ctrl+H)",
      icon: TerminalWindow,
      run: () => (setQSearch(""), setQClear(false), setQOpen(true)),
      off: false,
    },
    { label: "Backup", hint: pgLike(activeEngine) ? "dump ทั้ง database เป็นไฟล์ .sql" : "ยังทำได้เฉพาะ Postgres / Redshift", icon: FloppyDisk, run: backup, off: !connected || !pgLike(activeEngine) },
    { label: "Restore", hint: "รันไฟล์ .sql กลับเข้า database นี้", icon: ArrowCounterClockwise, run: pickRestore, off: !connected || activeRo },
    {
      label: "Sync",
      hint: "ทำให้ตารางใน DB อื่นเหมือนตัวนี้",
      icon: ArrowsLeftRight,
      run: () =>
        conns.filter((c) => live[c.id]).length < 2
          ? say("ต้องเชื่อมต่ออย่างน้อย 2 connection (ต้นทางกับปลายทาง) ก่อน")
          : setSyncOpen(true),
      off: !connected || !pgLike(activeEngine),
    },
    {
      label: "Truncate preset",
      hint: "ชุดตารางที่ล้างพร้อมกัน — ตั้งไว้ก่อน รันเมื่อพร้อม (เช่นเคลียร์ UAT)",
      icon: Eraser,
      run: () => setTruncOpen(true),
      off: !connected,
    },
    {
      label: "Sessions",
      hint: activeEngine === "sqlite" ? "SQLite ไม่มี session" : "ใครต่ออยู่ ใครโดน lock ขวาง — ยกเลิก query / ตัด session ได้",
      icon: Pulse,
      run: () => setSessConn(activeConn),
      off: !connected || activeEngine === "sqlite",
    },
    { label: "Export connections", hint: "รายการ connection เป็นไฟล์ .json (ไม่มี password)", icon: ExportIcon, run: exportConns, off: !conns.length },
    { label: "Import connections", hint: "เพิ่ม connection จากไฟล์ที่คนอื่นส่งมา", icon: AddressBook, run: importConns, off: false },
  ];

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <MarkMark />
          MarkDB
          <button className="verbtn" title="ประวัติเวอร์ชัน / ตรวจหาอัปเดต" onClick={openUpdates}>
            v{version}
            {update && <span className="newbadge">new update</span>}
          </button>
          <button
            className="themebtn"
            title={`ธีม: ${THEMES.find((x) => x.id === theme)!.name} — คลิกเพื่อเปลี่ยน`}
            onClick={() => setTheme((x) => THEMES[(THEMES.findIndex((y) => y.id === x) + 1) % THEMES.length].id)}
          >
            {theme === "system" ? <Monitor size={14} /> : theme === "dark" ? <Moon size={14} /> : <Sun size={14} />}
          </button>
        </div>

        <div className="side-section">
          <div className="side-label">
            <span
              className="sidefold"
              title={connsOpen ? "พับ — เหลือแค่ connection ที่ใช้อยู่" : "กางดู connection ทั้งหมด"}
              onClick={() => setConnsOpen((o) => !o)}
            >
              <CaretRight size={10} weight="bold" className={connsOpen ? "caret open" : "caret"} />
              <Plug size={13} weight="duotone" /> connections
              {!connsOpen && <em>{conns.length}</em>}
            </span>
            <button title="เพิ่ม connection" onClick={() => {
                setTest(null);
                setForm({ ...BLANK, id: uid() });
              }}>
              <Plus size={14} weight="bold" />
            </button>
          </div>
          {grouped(conns).map((g) => {
            // พับอยู่: โชว์แค่ connection ที่ใช้อยู่ (ยังไม่ได้เลือกอันไหน = โชว์ทั้งหมดให้เลือก)
            const compact = !connsOpen && conns.some((c) => c.id === activeConn);
            if (compact && !g.items.some((c) => c.id === activeConn)) return null;
            const saveName = () => {
              if (gRename && gRename.to.trim() !== g.name) {
                setConns((cs) => renameGroup(cs, g.name, gRename.to));
                // พับอยู่ก็ให้ยังพับอยู่หลังเปลี่ยนชื่อ
                setFolded((f) => f.map((x) => (x === g.name ? gRename.to.trim() : x)));
              }
              setGRename(null);
            };
            return (
              <div key={g.name} className="cgroup">
                {!compact && <div className="cghead">
                  {gRename?.from === g.name ? (
                    <input
                      autoFocus
                      value={gRename.to}
                      placeholder="ว่าง = จัดกลุ่มตาม host"
                      onChange={(e) => setGRename({ from: g.name, to: e.target.value })}
                      onBlur={saveName}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") saveName();
                        if (e.key === "Escape") setGRename(null);
                      }}
                    />
                  ) : (
                    <>
                      <span
                        className="cgname"
                        title={`${g.name} — คลิกเพื่อพับ/กาง`}
                        onClick={() => setFolded((f) => (f.includes(g.name) ? f.filter((x) => x !== g.name) : [...f, g.name]))}
                      >
                        <CaretRight size={9} weight="bold" className={folded.includes(g.name) ? "" : "open"} />
                        {g.name}
                      </span>
                      <em>{g.items.length}</em>
                      <button title="เปลี่ยนชื่อกลุ่ม" onClick={() => setGRename({ from: g.name, to: g.name })}>
                        <PencilSimple size={11} />
                      </button>
                    </>
                  )}
                </div>}
                {(compact || !folded.includes(g.name)) && g.items.filter((c) => !compact || c.id === activeConn).map((c) => (
                <button
                  key={c.id}
                  className={"conn" + (activeConn === c.id ? " on" : "")}
                  title={connUrl(c)}
                  onClick={() => (live[c.id] ? setActiveConn(c.id) : !connecting && doConnect(c))}
                >
                  <EngineLogo engine={c.engine ?? "postgres"} size={15} />
                  <span>{c.name}</span>
                  {c.prod && <em className="envtag prod">PROD</em>}
                  {c.readonly && <em className="envtag ro">RO</em>}
                  {connecting === c.id ? (
                    <Spinner size={12} className="spin cspin" />
                  ) : (
                    <span className={"cdot" + (live[c.id] ? " on" : "")} />
                  )}
                  {live[c.id] && (
                    <span
                      className="x"
                      title="ตัดการเชื่อมต่อ"
                      onClick={(e) => {
                        e.stopPropagation();
                        dropConn(c.id);
                      }}
                    >
                      <Plug size={13} />
                    </span>
                  )}
                  <span
                    className="x"
                    title="แก้ไข"
                    onClick={(e) => {
                      e.stopPropagation();
                      setTest(null);
                      setForm(c);
                    }}
                  >
                    <PencilSimple size={13} />
                  </span>
                  {connErr[c.id] && (
                    <span className="connerr" title={connErr[c.id]}>
                      {connErr[c.id]}
                    </span>
                  )}
                  <span
                    className="x"
                    style={{ marginLeft: 4 }}
                    title="ลบ"
                    onClick={(e) => {
                      e.stopPropagation();
                      dropConn(c.id);
                      setConns((cs) => cs.filter((x) => x.id !== c.id));
                    }}
                  >
                    <Trash size={13} />
                  </span>
                </button>
                ))}
              </div>
            );
          })}
          {!conns.length && (
            <div style={{ color: "var(--dim)", padding: "6px 10px", fontSize: 12 }}>
              ยังไม่มี — กด + เพื่อเพิ่ม
            </div>
          )}
        </div>

        <div className="side-section" style={{ paddingBottom: 0 }}>
          <div className="side-label">
            <TableIcon size={13} weight="duotone" /> tables ({shown.length})
            <button title="ER diagram" onClick={openEr} disabled={!connected}>
              <TreeStructure size={14} weight="bold" />
            </button>
            <button title="รีเฟรช" onClick={refresh}>
              <ArrowClockwise size={14} weight="bold" />
            </button>
          </div>
          <div style={{ position: "relative", marginBottom: 6 }}>
            <MagnifyingGlass
              size={14}
              style={{ position: "absolute", left: 9, top: 9, color: "var(--dim)" }}
            />
            <input
              placeholder="ค้นหาตาราง"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              style={{ paddingLeft: 28 }}
            />
          </div>
        </div>

        <div className="tables">
          {tree.map(([sch, groups]) => {
            const sk = `schema:${sch}`;
            const sOpen = isOpen(sk, tree.length === 1);
            const n = Object.values(groups).reduce((a, g) => a + g.length, 0);
            return (
              <Fragment key={sk}>
                <div className="tnode schema" onClick={() => toggle(sk)} title={`schema ${sch}`}>
                  <CaretRight size={10} weight="bold" className={sOpen ? "caret open" : "caret"} />
                  {sOpen ? <FolderOpen size={15} weight="duotone" /> : <Folder size={15} weight="duotone" />}
                  <span>{sch}</span>
                  <em>{n}</em>
                </div>
                {sOpen &&
                  GROUPS.filter((g) => groups[g.kind]).map((g) => {
                    const gk = `grp:${sch}:${g.kind}`;
                    const gOpen = isOpen(gk, g.kind === "table");
                    return (
                      <Fragment key={gk}>
                        <div className={"tnode grp k-" + g.kind} onClick={() => toggle(gk)}>
                          <CaretRight size={10} weight="bold" className={gOpen ? "caret open" : "caret"} />
                          <g.icon size={15} weight="duotone" />
                          <span>{g.label}</span>
                          <em>{groups[g.kind].length}</em>
                        </div>
                        {gOpen &&
                          groups[g.kind].map((t) => {
                            const tk = `tbl:${sch}.${t.name}`;
                            const tOpen = isOpen(tk, false);
                            return (
                              <Fragment key={tk}>
                                <div
                                  className={
                                    "tbl k-" + g.kind + (picked?.name === t.name && picked?.schema === t.schema ? " on" : "")
                                  }
                                  title={`${t.schema}.${t.name} — ดับเบิลคลิก = SELECT, คลิกขวา = เมนู`}
                                  onClick={() => setPicked(t)}
                                  onDoubleClick={() => openTable(t)}
                                  onContextMenu={(e) => {
                                    e.preventDefault();
                                    setPicked(t);
                                    setTblMenu({ x: e.clientX, y: e.clientY, t });
                                  }}
                                >
                                  <button
                                    className="tblcaret"
                                    title={tOpen ? "ซ่อนคอลัมน์" : "ดูคอลัมน์และ type"}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggle(tk);
                                    }}
                                    onDoubleClick={(e) => e.stopPropagation()}
                                  >
                                    <CaretRight size={10} weight="bold" className={tOpen ? "caret open" : "caret"} />
                                  </button>
                                  <g.icon size={15} weight="duotone" />
                                  <span>{t.name}</span>
                                </div>
                                {tOpen && (
                                  <div className="tblcols">
                                    {(live[activeConn]?.cols ?? [])
                                      .filter(([s, n]) => s === t.schema && n === t.name)
                                      .map(([, , c, ty]) => (
                                        <div key={c} className="tblcol" title={`${c} · ${ty}`}>
                                          <span>{c}</span>
                                          <b className={"htype t-" + typeKind(ty)}>{shortType(ty)}</b>
                                        </div>
                                      ))}
                                  </div>
                                )}
                              </Fragment>
                            );
                          })}
                      </Fragment>
                    );
                  })}
              </Fragment>
            );
          })}
        </div>

        <div className="side-foot">
          <button
            className={"btn sm toolsbtn" + (toolsOpen ? " on" : "")}
            onClick={() => setToolsOpen((o) => !o)}
            title="Import, Export, History, Backup, Restore, Sync"
          >
            <SquaresFour size={15} weight="duotone" /> เครื่องมือ
            {hasUndo && <em className="dot" />}
            <CaretUp size={12} className={toolsOpen ? "flip" : ""} style={{ marginLeft: "auto" }} />
          </button>
          {toolsOpen && (
            <>
              <div className="ctx-backdrop" onMouseDown={() => setToolsOpen(false)} />
              <div className="toolsmenu">
                {tools.map((t) => (
                  <button
                    key={t.label}
                    disabled={t.off}
                    onClick={() => {
                      setToolsOpen(false);
                      t.run();
                    }}
                  >
                    <t.icon size={16} weight="duotone" />
                    <span>
                      <b>
                        {t.label}
                        {t.dot && <em className="dot" />}
                      </b>
                      <em>{t.hint}</em>
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </aside>

      <main className={"main" + (tabInfo?.prod ? " prod" : "")}>
        <div className="tabbar">
          <button
            className={"btn sm" + (closeSel ? " on" : "")}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setCloseSel(closeSel ? null : { ids: new Set(), x: r.left, y: r.bottom + 6 });
            }}
            disabled={tabs.length === 1 && !tabs[0].sql}
            title="เลือกปิดแท็บ query — ทั้งหมด หรือเฉพาะบางอัน"
          >
            <X size={14} weight="bold" /> Close options
            <CaretDown size={11} weight="bold" />
          </button>
          {closeSel && (
            <>
              <div className="ctx-backdrop" onMouseDown={() => setCloseSel(null)} />
              <div className="closemenu" style={{ left: closeSel.x, top: closeSel.y }}>
                <div className="closehead">
                  <b>เลือกแท็บที่จะปิด</b>
                  <button
                    className="btn ghost sm"
                    onClick={() => setCloseSel({ ...closeSel, ids: new Set(tabs.map((t) => t.id)) })}
                  >
                    เลือกทั้งหมด
                  </button>
                  <button className="btn ghost sm" onClick={() => setCloseSel({ ...closeSel, ids: new Set() })}>
                    เอาออกทั้งหมด
                  </button>
                </div>
                <div className="closelist">
                  {tabs.map((t) => (
                    <label key={t.id} className={"check" + (t.id === tab?.id ? " cur" : "")}>
                      <input
                        type="checkbox"
                        checked={closeSel.ids.has(t.id)}
                        onChange={() => {
                          const ids = new Set(closeSel.ids);
                          if (ids.has(t.id)) ids.delete(t.id);
                          else ids.add(t.id);
                          setCloseSel({ ...closeSel, ids });
                        }}
                      />
                      <span>{t.title}</span>
                      {t.id === tab?.id && <em>แท็บนี้</em>}
                      {t.running && <em>กำลังรัน</em>}
                    </label>
                  ))}
                </div>
                <div className="closefoot">
                  <button
                    className="btn sm"
                    disabled={tabs.length < 2}
                    onClick={() => {
                      closeTabs(new Set(tabs.filter((t) => t.id !== tab?.id).map((t) => t.id)));
                      setCloseSel(null);
                    }}
                    title="เก็บไว้แค่แท็บที่เปิดอยู่"
                  >
                    ปิดอื่น ๆ
                  </button>
                  <button
                    className="btn sm"
                    onClick={() => {
                      closeAll();
                      setCloseSel(null);
                    }}
                  >
                    Close all
                  </button>
                  <button
                    className="btn primary sm"
                    disabled={!closeSel.ids.size}
                    onClick={() => {
                      closeTabs(closeSel.ids);
                      setCloseSel(null);
                    }}
                  >
                    ปิดที่เลือก ({closeSel.ids.size})
                  </button>
                </div>
              </div>
            </>
          )}
          {/* แท็บเยอะเกินจอ: หมุนลูกกลิ้งเลื่อนซ้าย-ขวาได้ */}
          <div className="tabscroll" ref={tabScroll} onWheel={(e) => (e.currentTarget.scrollLeft += e.deltaY || e.deltaX)}>
          {tabs.map((t) => (
            <div
              key={t.id}
              data-id={t.id}
              className={"tab" + (t.id === tab?.id ? " on" : "")}
              onClick={() => setActiveTab(t.id)}
            >
              {t.running ? (
                <Spinner size={13} className="spin" />
              ) : (
                <Lightning size={13} weight="duotone" />
              )}
              <span>{t.title}</span>
              {t.conn !== activeConn && conns.find((c) => c.id === t.conn) && (
                <em className="tabconn">{conns.find((c) => c.id === t.conn)!.name}</em>
              )}
              <span
                className="x"
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(t.id);
                }}
              >
                <X size={12} weight="bold" />
              </span>
            </div>
          ))}
          </div>
          <button className="btn primary sm newq" onClick={addTab} title="New Query (Ctrl+N)">
            <Plus size={15} weight="bold" /> New Query
          </button>
        </div>

        <div className="toolbar">
          {tabInfo?.prod && (
            <span className="envbadge prod" title="connection นี้เป็น production — คำสั่งที่แก้ข้อมูลจะถามก่อนรัน">
              <ShieldWarning size={14} weight="fill" /> PROD
            </span>
          )}
          {ro && (
            <span className="envbadge ro" title="connection นี้อ่านได้อย่างเดียว">
              <LockSimple size={13} weight="fill" /> อ่านอย่างเดียว
            </span>
          )}
          <button
            className="btn primary sm"
            onClick={runNow}
            disabled={!connected || tab?.running}
            title={hasSel ? "รันเฉพาะที่ลากคลุมไว้" : "รันเฉพาะคำสั่งที่เคอร์เซอร์อยู่ (คั่นด้วย ;)"}
          >
            <Play size={14} weight="fill" /> {hasSel ? "Run selection" : "Run"}{" "}
            <span style={{ opacity: 0.55 }}>Ctrl+↵</span>
          </button>
          <button
            className="btn sm"
            onClick={() => explainNow(false)}
            disabled={!connected || tab?.running}
            title="แผนการรัน query ของคำสั่งที่เคอร์เซอร์อยู่ — ดูว่าช้าตรงไหน ใช้ index ไหม (Ctrl+E)"
          >
            <TreeStructure size={14} weight="duotone" /> Explain
          </button>
          <button
            className="btn sm"
            onClick={formatNow}
            disabled={!tab?.sql.trim()}
            title={hasSel ? "จัดรูปเฉพาะที่ลากคลุม (Shift+Alt+F)" : "จัดรูป SQL ทั้ง editor (Shift+Alt+F)"}
          >
            <TextAlignLeft size={14} />
          </button>
          <button
            className={"btn sm starbtn" + (tabSaved ? " on" : "")}
            onClick={starNow}
            disabled={!tab?.sql.trim()}
            title={tabSaved ? "บันทึกไว้แล้ว — ดูได้ที่ Ctrl+H → บันทึกไว้" : "บันทึก query นี้ไว้ใช้ซ้ำ (Ctrl+S)"}
          >
            <Star size={14} weight={tabSaved ? "fill" : "duotone"} />
          </button>
          <button
            className={"btn sm" + (aiOpen ? " on" : "")}
            onClick={() => setAiOpen((o) => !o)}
            title="ให้ AI เขียน SQL จากคำอธิบาย (ใช้ Claude Code หรือ Codex CLI ที่ login ไว้ในเครื่อง)"
          >
            <Sparkle size={14} weight="duotone" /> AI <span style={{ opacity: 0.55 }}>Ctrl+K</span>
          </button>
          <button
            className="btn sm"
            onClick={openAddRow}
            disabled={!canAddRow}
            title={canAddRow ? `เพิ่มแถวใน ${target}` : "ต้องเป็น select จากตารางเดียวถึงจะเพิ่มแถวได้"}
          >
            <RowsPlusBottom size={15} weight="duotone" /> Add row
          </button>
          <button
            className="btn sm"
            onClick={() =>
              selRows.length === 1 && tab?.res && setConfirmDel(tab.res.rows[selRows[0]])
            }
            disabled={!editable || selRows.length !== 1}
            title={
              !editable
                ? editReason || "ลบแถวตรง ๆ ไม่ได้กับผลลัพธ์นี้"
                : selRows.length !== 1
                  ? "คลิกเลือกแถวเดียวก่อน (ลบทีละแถว)"
                  : "ลบแถวที่เลือก"
            }
          >
            <Trash size={15} weight="duotone" /> Delete row
          </button>
          <div className="seg">
            <button
              className={mode === "grid" ? "on" : ""}
              onClick={() => setMode("grid")}
              title="ดูเป็นตาราง"
            >
              <TableIcon size={14} weight="duotone" /> Grid
            </button>
            <button
              className={mode === "record" ? "on" : ""}
              onClick={() => setMode("record")}
              title="ดูทีละแถว คอลัมน์เรียงลงมา"
            >
              <Rows size={14} weight="duotone" /> Record
            </button>
            <button
              className={mode === "chart" ? "on" : ""}
              onClick={() => setMode("chart")}
              title="กราฟจากผลลัพธ์บนจอ — แท่ง / เส้น"
            >
              <ChartBar size={14} weight="duotone" /> Chart
            </button>
          </div>
          <div className="spacer" />
          {editable ? (
            <span
              style={{ color: "var(--dim)", fontSize: 12, whiteSpace: "nowrap" }}
              title="คลิกเลือก cell แล้วพิมพ์ได้เลย หรือกด Enter/F2 · Enter บันทึกแล้วลงแถวถัดไป · Tab บันทึกแล้วไปขวา · Esc ยกเลิก"
            >
              <PencilSimple size={12} style={{ verticalAlign: -1 }} /> เลือก cell แล้วพิมพ์เพื่อแก้ · Esc ยกเลิก
            </span>
          ) : (
            editReason && <span style={{ color: "var(--dim)", fontSize: 12 }}>{editReason}</span>
          )}
        </div>

        {aiOpen && (
          <div className="aibar">
            <Sparkle size={16} weight="duotone" className={aiBusy ? "aiicon busy" : "aiicon"} />
            <input
              autoFocus
              value={aiAsk}
              readOnly={aiBusy}
              placeholder={
                tab?.sql.trim()
                  ? "บอกว่าอยากได้ข้อมูลอะไร หรือสั่งแก้ SQL ที่อยู่ใน editor…"
                  : "บอกว่าอยากได้ข้อมูลอะไร เช่น meter ที่ active แต่ถูกลบไปแล้ว เรียงตาม CC"
              }
              onChange={(e) => setAiAsk(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") genSql();
                if (e.key === "Escape") {
                  e.stopPropagation();
                  if (aiBusy) invoke("ai_cancel");
                  else setAiOpen(false);
                }
              }}
            />
            <select
              value={ai.model}
              disabled={aiBusy}
              onChange={(e) => setAi({ ...ai, model: e.target.value })}
              title="โมเดล"
            >
              {[...new Set(aiModels.map((m) => m.cli))].map((cli) => (
                <optgroup key={cli} label={cli}>
                  {aiModels.filter((m) => m.cli === cli).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <select
              value={ai.effort}
              disabled={aiBusy}
              onChange={(e) => setAi({ ...ai, effort: e.target.value })}
              title="effort — ยิ่งสูงยิ่งคิดนาน"
            >
              {AI_EFFORTS.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
            {aiBusy ? (
              <button className="btn sm" onClick={() => invoke("ai_cancel")} title="หยุด (Esc)">
                <Stop size={13} weight="fill" /> หยุด
              </button>
            ) : (
              <button className="btn primary sm" onClick={genSql} disabled={!aiAsk.trim()}>
                เขียน SQL
              </button>
            )}
            <button className="btn ghost sm" onClick={() => setAiOpen(false)} title="ปิด (Esc)">
              <X size={13} />
            </button>
            {aiErr && <div className="aierr">{aiErr}</div>}
          </div>
        )}

        <div className="editor" style={{ height: editorH }}>
          <CodeMirror
            ref={cmRef}
            value={tab?.sql ?? ""}
            height={`${editorH}px`}
            theme={EDITOR_THEMES[isLight ? "light" : "dark"]}
            extensions={cmExt}
            onChange={(v) => tab && patch(tab.id, { sql: v })}
            onUpdate={(u) => {
              if (u.selectionSet || u.docChanged) setHasSel(!u.state.selection.main.empty);
            }}
            basicSetup={{
              foldGutter: false,
              highlightActiveLineGutter: false,
              autocompletion: false, // ใช้ตัวที่ตั้ง keymap เองใน cmExt แทน
            }}
          />
        </div>

        <div className="dragbar" onMouseDown={startDrag} />

        {!tab?.err && tab?.res?.sets && tab.res.sets.length > 1 && (
          <div className="setbar">
            {(() => {
              const sets = tab.res.sets;
              const res = tab.res;
              // ชุดที่ backend เลือกให้ตอนแรก = select ตัวสุดท้าย (ไม่มีก็ตัวสุดท้าย)
              const first = sets.map((x) => x.columns.length > 0).lastIndexOf(true);
              const on = tab.setIdx ?? (first >= 0 ? first : sets.length - 1);
              const sql = statements(tab.ran ?? "");
              return sets.map((st, i) => (
                <button
                  key={i}
                  className={i === on ? "on" : ""}
                  title={sql.length === sets.length ? sql[i].trim() : undefined}
                  onClick={() => patch(tab.id, { setIdx: i, res: { ...res, ...st } })}
                >
                  <b>{i + 1}</b>
                  <span>
                    {sql.length === sets.length
                      ? sql[i].replace(/--[^\n]*/g, " ").replace(/\s+/g, " ").trim().slice(0, 40)
                      : `คำสั่งที่ ${i + 1}`}
                  </span>
                  <em>{st.columns.length ? `${st.rows.length.toLocaleString()} แถว` : `กระทบ ${st.affected.toLocaleString()}`}</em>
                </button>
              ));
            })()}
          </div>
        )}

        {!tab?.plan && (tab?.res?.columns.length || (qfLive && tab?.err)) ? (
          <div className="findbar">
            <div className="seg findmode">
              <button
                className={findMode === "search" || !canWhere ? "on" : ""}
                onClick={() => setFindMode("search")}
                title="ค้นหาคำในผลลัพธ์ที่โหลดมาแล้ว ไม่รันใหม่"
              >
                <MagnifyingGlass size={13} /> Search
              </button>
              <button
                className={findMode === "query" && canWhere ? "on" : ""}
                onClick={() => setFindMode("query")}
                disabled={!canWhere}
                title={
                  canWhere
                    ? "พิมพ์เงื่อนไข where เช่น key = '123' แล้ว Enter — รันใหม่ที่ database"
                    : "ใช้ได้กับผลลัพธ์จาก SELECT ที่แบ่งหน้าได้"
                }
              >
                <Funnel size={13} /> Query
              </button>
            </div>
            {findMode === "query" && canWhere ? (
              <div className={"filterbox wide where" + (qfLive ? " on" : "")}>
                <span className="wherekw">WHERE</span>
                <input
                  value={qtext}
                  spellCheck={false}
                  placeholder="key = '123' and status = 'ACTIVE' — กด Enter เพื่อกรอง"
                  onChange={(e) => setQtext(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !tab?.running) applyWhere(qtext);
                  }}
                />
                {(qtext || qfLive) && (
                  <button
                    onClick={() => {
                      setQtext("");
                      if (qfLive) applyWhere("");
                    }}
                    title="ล้างตัวกรอง แล้วรันคำสั่งเดิม"
                  >
                    <X size={11} weight="bold" />
                  </button>
                )}
              </div>
            ) : (
              <div className="filterbox wide">
                <input
                  placeholder="ค้นหาในผลลัพธ์ที่โหลดมาแล้ว (ทุกคอลัมน์)"
                  value={gridFilter}
                  onChange={(e) => setGridFilter(e.target.value)}
                />
                {gridFilter && (
                  <button onClick={() => setGridFilter("")} title="ล้าง">
                    <X size={11} weight="bold" />
                  </button>
                )}
              </div>
            )}
            <button
              className={"btn sm" + (valOpen ? " on" : "")}
              onClick={() => setValOpen((o) => !o)}
              title="แผงดูค่าเต็มของ cell ที่เลือก — JSON จัดรูปให้"
            >
              <BracketsCurly size={14} weight="duotone" /> Value
            </button>
          </div>
        ) : null}

        {tab?.plan && !tab.running && !tab.err ? (
          <ExplainView
            plan={tab.plan}
            canAnalyze={tabDialect === "postgres" || tabDialect === "mysql" || !tabDialect}
            busy={!!tab.running}
            onAnalyze={() => explainNow(true)}
            onClose={() => patch(tab.id, { plan: undefined })}
          />
        ) : tab?.err ? (
          <div className="result">
            <div className="err">{tab.err}</div>
            {tab.failed && (
              <div className="errfix">
                <button className="btn sm" disabled={aiBusy} onClick={fixSql}>
                  {aiBusy ? <Spinner size={14} className="spin" /> : <Sparkle size={14} weight="duotone" />}
                  {aiBusy ? "AI กำลังแก้…" : "ให้ AI แก้"}
                </button>
                <span>แก้เฉพาะคำสั่งที่ error ใน editor ให้ดูก่อน — ยังไม่รัน</span>
              </div>
            )}
          </div>
        ) : tab?.res && !tab.res.columns.length ? (
          <div className="result">
            <div className="donecard">
              <div className="donehead">
                <CheckCircle size={18} weight="fill" />
                <b>สำเร็จ</b>
                <span>
                  กระทบ <b>{tab.res.affected.toLocaleString()}</b> แถว · {tab.res.elapsed_ms} ms ·{" "}
                  {conns.find((c) => c.id === (tab.conn || activeConn))?.name}
                  {tab.ranAt ? ` · ${new Date(tab.ranAt).toLocaleTimeString("th-TH")}` : ""}
                </span>
              </div>
              {tab.res.deleted && tab.res.affected > 0 && (
                <div className={"donenote" + (tab.res.deleted.partial ? " warnc" : "")}>
                  {tab.res.deleted.partial
                    ? `ลบ ${tab.res.affected.toLocaleString()} แถว — มากเกินกว่าที่เก็บไว้ย้อนกลับได้ (1,000 แถว)`
                    : `เก็บ ${tab.res.deleted.rows.length.toLocaleString()} แถวที่ถูกลบไว้ใน History แล้ว — ย้อนกลับได้`}
                  {!tab.res.deleted.partial && (
                    <button className="btn sm" onClick={openHistory}>
                      <ClockCounterClockwise size={13} weight="duotone" /> เปิด History
                    </button>
                  )}
                </div>
              )}
              {tab.ran && (
                <>
                  <div className="donelabel">คำสั่งที่รัน</div>
                  <pre className="donesql">{tab.ran}</pre>
                </>
              )}
            </div>
          </div>
        ) : tab?.res && mode === "chart" ? (
          <ChartView res={tab.res} />
        ) : tab?.res ? (
          <div className="resrow">
          <Grid
            res={tab.res}
            pk={rowKey ?? []}
            editable={editable}
            filter={gridFilter}
            mode={mode === "chart" ? "grid" : mode}
            onEdit={editCell}
            onSelect={setSelRows}
            onExportJson={(rows) => exportAs("json", rows)}
            onOrder={tail ? orderBy : undefined}
            onFilter={tail ? filterBy : undefined}
            onPasteCells={editable ? pasteInto : undefined}
            serverOrder={tail?.order}
            dialect={tabDialect}
            newCols={editable && tcols[keyId]?.length ? tcols[keyId] : undefined}
            types={colTypes}
            onInsert={insertNew}
            onCopy={(txt) => {
              navigator.clipboard?.writeText(txt);
              say("คัดลอกแล้ว");
            }}
            onCell={setCell}
          />
          {valOpen && (
            <ValueView
              cell={cell}
              onClose={() => setValOpen(false)}
              onCopy={(txt) => {
                navigator.clipboard?.writeText(txt);
                say("คัดลอกแล้ว");
              }}
            />
          )}
          </div>
        ) : (
          <div className="result">
            <div className="empty">
              {tab?.running ? (
                <>
                  <Spinner size={26} className="spin" />
                  <div>กำลังรัน query…</div>
                </>
              ) : (
                <>
                  <Database size={34} weight="duotone" />
                  <div>
                    {connected
                      ? "ดับเบิลคลิกตารางทางซ้าย หรือพิมพ์ SQL แล้วกด Ctrl+Enter"
                      : "กด + เพิ่ม connection เพื่อเริ่มต้น"}
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        <div className="status">
          <span className={"dot" + (connected ? " on" : "")} />
          <span>
            {connected ? conns.find((c) => c.id === activeConn)?.name : "ไม่ได้เชื่อมต่อ"}
          </span>
          {tab?.res && (
            <>
              <span>
                <b>{tab.res.rows.length}</b> แถว
              </span>
              <span>
                <b>{tab.res.elapsed_ms}</b> ms
              </span>
              {selRows.length > 0 && (
                <span>
                  เลือก <b>{selRows.length}</b> แถว
                </span>
              )}
              {tab.res.truncated && <span>ตัดที่ 5000 แถว</span>}
            </>
          )}
          {tail && tab?.res && (
            <span className="pager">
              <button
                title="หน้าก่อน"
                disabled={tab.running || !tail.limit || !tail.offset}
                onClick={() => rerunTail({ offset: Math.max(0, (tail.offset ?? 0) - (tail.limit ?? 0)) || null })}
              >
                <CaretLeft size={12} weight="bold" />
              </button>
              <span>
                {tab.res.rows.length
                  ? `${((tail.offset ?? 0) + 1).toLocaleString()}–${((tail.offset ?? 0) + tab.res.rows.length).toLocaleString()}`
                  : "0"}
              </span>
              <button
                title="หน้าถัดไป"
                disabled={tab.running || !tail.limit || tab.res.rows.length < tail.limit}
                onClick={() => rerunTail({ offset: (tail.offset ?? 0) + (tail.limit ?? 0) })}
              >
                <CaretRight size={12} weight="bold" />
              </button>
              <select
                value={tail.limit ?? "all"}
                disabled={tab.running}
                title="จำนวนแถวต่อหน้า (แก้ limit ใน SQL)"
                onChange={(e) =>
                  rerunTail(
                    e.target.value === "all"
                      ? { limit: null, offset: null }
                      : { limit: Number(e.target.value), offset: null },
                  )
                }
              >
                {[...new Set([...PAGE_SIZES, ...(tail.limit !== null ? [tail.limit] : [])])]
                  .sort((a, b) => a - b)
                  .map((n) => (
                    <option key={n} value={n}>
                      {n} / หน้า
                    </option>
                  ))}
                <option value="all">ทั้งหมด</option>
              </select>
              <button
                className="all"
                title="เอา limit ออก (สูงสุด 5,000 แถว)"
                disabled={tab.running || tail.limit === null}
                onClick={() => rerunTail({ limit: null, offset: null })}
              >
                แสดงทั้งหมด
              </button>
            </span>
          )}
          <span style={{ flex: 1 }} />
          {working && (
            <span className="working">
              <Spinner size={12} className="spin" /> {working}
            </span>
          )}
        </div>
      </main>

      {form && (
        <div className="overlay">
          <div className="modal">
            <Close on={() => setForm(null)} />
            <h3>
              <Plug size={17} weight="duotone" /> Connection
            </h3>
            <p>เลือกชนิดฐานข้อมูล แล้วกรอกทีละช่อง หรือวาง connection string ลงช่อง Host</p>

            <div className="engines">
              {ENGINES.map(({ id: e, name }) => (
                <button
                  key={e}
                  className={"engine" + (form.engine === e ? " on" : "")}
                  onClick={() =>
                    setForm({
                      ...form,
                      engine: e,
                      // พอร์ตยังเป็นค่าเริ่มต้นของอีกฝั่งอยู่ค่อยเปลี่ยนให้ ไม่ทับที่พิมพ์เอง
                      port: form.port === PORTS[form.engine] || !form.port ? PORTS[e] : form.port,
                      // ค่าตั้งต้นของ Postgres (localhost / postgres) ไม่มีความหมายกับ SQLite / MySQL
                      ...(e === "sqlite" ? { host: "", user: "", pass: "", ssl: false, db: form.engine === "sqlite" ? form.db : "" } : {}),
                      ...(e === "mysql" && form.user === "postgres" ? { user: "root", db: form.db === "postgres" ? "" : form.db } : {}),
                    })
                  }
                >
                  <EngineLogo engine={e} size={26} />
                  <b>{name}</b>
                  <em>{e === "sqlite" ? "ไฟล์ในเครื่อง" : `พอร์ต ${PORTS[e]}`}</em>
                </button>
              ))}
            </div>

            <div className="field">
              <label>ชื่อเรียก</label>
              <input
                autoFocus
                placeholder="local dev"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>

            {form.engine === "sqlite" ? (
              <div className="field">
                <label>ไฟล์ database</label>
                <div className="filepick">
                  <input
                    placeholder="C:\data\app.db"
                    value={form.db}
                    onChange={(e) => setForm({ ...form, db: e.target.value.replace(/^sqlite:(\/\/)?/i, "") })}
                  />
                  <button
                    className="btn sm"
                    onClick={async () => {
                      const path = await open({ filters: [{ name: "SQLite", extensions: ["db", "sqlite", "sqlite3", "db3"] }, { name: "ทุกไฟล์", extensions: ["*"] }] });
                      if (typeof path === "string") setForm((f) => f && { ...f, db: path, name: f.name || path.split(/[\\/]/).pop() || "" });
                    }}
                  >
                    เลือกไฟล์
                  </button>
                </div>
              </div>
            ) : (
            <>
            <div className="field row2">
              <div>
                <label>Host</label>
                <input
                  placeholder={form.engine === "mysql" ? "localhost หรือ mysql://…" : "localhost หรือ postgres://…"}
                  value={form.url ?? form.host}
                  onBlur={() => setForm((f) => f && splitUrl(f))}
                  onChange={(e) => {
                    const v = e.target.value;
                    // วาง URL มา → เก็บเป็น URL ล้วนแทนการแยกช่อง
                    setForm(
                      /^(postgres|mysql|mariadb|sqlite):/i.test(v)
                        ? { ...form, url: v }
                        : { ...form, url: undefined, host: v },
                    );
                  }}
                />
              </div>
              <div>
                <label>Port</label>
                <input
                  value={form.port}
                  onChange={(e) => setForm({ ...form, port: e.target.value })}
                />
              </div>
            </div>

            <div className="field row2 even">
              <div>
                <label>User</label>
                <input
                  value={form.user}
                  onChange={(e) => setForm({ ...form, user: e.target.value })}
                />
              </div>
              <div>
                <label>Password</label>
                <input
                  type="password"
                  value={form.pass}
                  onChange={(e) => setForm({ ...form, pass: e.target.value })}
                />
              </div>
            </div>

            <div className="field">
              <label>Database</label>
              <input value={form.db} onChange={(e) => setForm({ ...form, db: e.target.value })} />
            </div>
            </>
            )}

            <div className="field">
              <label>Group</label>
              <input
                list="conn-groups"
                value={form.group ?? ""}
                placeholder={`ว่าง = จัดกลุ่มตาม host (${form.host || "—"})`}
                onChange={(e) => setForm({ ...form, group: e.target.value })}
              />
              <datalist id="conn-groups">
                {grouped(conns).map((g) => (
                  <option key={g.name} value={g.name} />
                ))}
              </datalist>
            </div>

            {form.engine !== "sqlite" && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={form.ssl}
                  onChange={(e) => setForm({ ...form, ssl: e.target.checked })}
                />
                ใช้ SSL ({form.engine === "mysql" ? "ssl-mode=REQUIRED" : "sslmode=require"})
              </label>
            )}
            <label className="check">
              <input
                type="checkbox"
                checked={!!form.prod}
                onChange={(e) => setForm({ ...form, prod: e.target.checked })}
              />
              Production — แถบสีแดง และถามก่อนรันคำสั่งที่แก้ข้อมูล
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={!!form.readonly}
                onChange={(e) => setForm({ ...form, readonly: e.target.checked })}
              />
              อ่านอย่างเดียว — ห้ามแก้ข้อมูลทุกทาง (ถ้าเชื่อมต่ออยู่ ให้ตัดแล้วต่อใหม่)
            </label>

            {form.engine !== "sqlite" && (
              <div className="sshbox">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!!form.ssh?.on}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        ssh: { host: "", port: "22", user: "", auth: "password", ...form.ssh, on: e.target.checked },
                      })
                    }
                  />
                  ต่อผ่าน SSH tunnel (bastion / jump host) — ช่อง Host ข้างบนคือที่อยู่ของ database ที่ SSH server มองเห็น
                </label>
                {form.ssh?.on && (
                  <>
                    <div className="field row2">
                      <div>
                        <label>SSH host</label>
                        <input
                          value={form.ssh.host}
                          placeholder="bastion.example.com"
                          onChange={(e) => setForm({ ...form, ssh: { ...form.ssh!, host: e.target.value, fingerprint: undefined } })}
                        />
                      </div>
                      <div>
                        <label>Port</label>
                        <input value={form.ssh.port} onChange={(e) => setForm({ ...form, ssh: { ...form.ssh!, port: e.target.value } })} />
                      </div>
                    </div>
                    <div className="field row2 even">
                      <div>
                        <label>SSH user</label>
                        <input value={form.ssh.user} onChange={(e) => setForm({ ...form, ssh: { ...form.ssh!, user: e.target.value } })} />
                      </div>
                      <div>
                        <label>เข้าด้วย</label>
                        <select
                          value={form.ssh.auth}
                          onChange={(e) => setForm({ ...form, ssh: { ...form.ssh!, auth: e.target.value as SshCfg["auth"] } })}
                        >
                          <option value="password">Password</option>
                          <option value="key">Private key</option>
                        </select>
                      </div>
                    </div>
                    {form.ssh.auth === "key" && (
                      <div className="field">
                        <label>ไฟล์ private key</label>
                        <div className="filepick">
                          <input
                            value={form.ssh.keyPath ?? ""}
                            placeholder="C:\Users\me\.ssh\id_ed25519"
                            onChange={(e) => setForm({ ...form, ssh: { ...form.ssh!, keyPath: e.target.value } })}
                          />
                          <button
                            className="btn sm"
                            onClick={async () => {
                              const path = await open({});
                              if (typeof path === "string") setForm((f) => (f?.ssh ? { ...f, ssh: { ...f.ssh, keyPath: path } } : f));
                            }}
                          >
                            เลือกไฟล์
                          </button>
                        </div>
                      </div>
                    )}
                    <div className="field">
                      <label>{form.ssh.auth === "key" ? "Passphrase ของ key (ถ้ามี)" : "SSH password"}</label>
                      <input type="password" value={form.sshPass ?? ""} onChange={(e) => setForm({ ...form, sshPass: e.target.value })} />
                    </div>
                    {form.ssh.fingerprint && (
                      <div className="sshfp">
                        <span title="host key ของ SSH server ที่จำไว้ตั้งแต่ต่อครั้งแรก — ถ้าไม่ตรงจะต่อไม่ได้">
                          host key ที่จำไว้: <code>{form.ssh.fingerprint}</code>
                        </span>
                        <button className="btn sm" onClick={() => setForm({ ...form, ssh: { ...form.ssh!, fingerprint: undefined } })}>
                          ล้าง
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {test && (
              <div className={"testres " + (test.ok ? "ok" : "bad")}>
                {test.ok ? <CheckCircle size={16} weight="fill" /> : <WarningCircle size={16} weight="fill" />}
                <span>{test.msg}</span>
              </div>
            )}

            <div className="modal-foot">
              <button className="btn sm" onClick={() => setForm(null)}>
                ยกเลิก
              </button>
              <button className="btn sm" onClick={() => testConn(form)} disabled={testing}>
                {testing ? <Spinner size={14} className="spin" /> : <Plug size={14} weight="duotone" />}
                {testing ? "กำลังทดสอบ…" : "Test connection"}
              </button>
              <button
                className="btn primary sm"
                onClick={() => {
                  const f = splitUrl(form);
                  const c = { ...f, name: f.name.trim() || f.db || f.engine };
                  setConns((cs) =>
                    cs.some((x) => x.id === c.id)
                      ? cs.map((x) => (x.id === c.id ? c : x))
                      : [...cs, c],
                  );
                  setForm(null);
                  doConnect(c);
                }}
              >
                บันทึก & เชื่อมต่อ
              </button>
            </div>
          </div>
        </div>
      )}

      {addRow && (
        <div className="overlay">
          <div className="modal wide">
            <Close on={() => setAddRow(null)} />
            <h3>
              <RowsPlusBottom size={17} weight="duotone" /> เพิ่มแถวใน {tab?.title}
            </h3>
            <p>เว้นว่างไว้ = ใช้ค่า default ของคอลัมน์ · พิมพ์ NULL = ใส่ค่าว่าง</p>
            <div className="cols">
              {addRow.cols.map((c) => (
                <label className="addrow" key={c.name}>
                  <span>
                    {c.pk && "🔑 "}
                    {c.name}
                    <em>{c.data_type}</em>
                  </span>
                  <input
                    value={addRow.vals[c.name] ?? ""}
                    placeholder={c.default || (c.nullable ? "NULL" : "ต้องกรอก")}
                    onChange={(e) =>
                      setAddRow({ ...addRow, vals: { ...addRow.vals, [c.name]: e.target.value } })
                    }
                  />
                </label>
              ))}
            </div>
            <div className="modal-foot">
              <button className="btn sm" onClick={() => setAddRow(null)}>
                ยกเลิก
              </button>
              <button className="btn primary sm" onClick={saveNewRow}>
                เพิ่มแถว
              </button>
            </div>
          </div>
        </div>
      )}

      {tblMenu && (
        <>
          <div
            className="ctx-backdrop"
            onMouseDown={() => setTblMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setTblMenu(null);
            }}
          />
          <div className="ctxmenu" style={{ left: tblMenu.x, top: tblMenu.y }}>
            <div className="ctxhead">
              {tblMenu.t.schema}.{tblMenu.t.name}
            </div>
            <button onClick={() => (openTable(tblMenu.t), setTblMenu(null))}>
              <Play size={13} weight="fill" /> Open (run SELECT)
            </button>
            <button onClick={() => (openTable(tblMenu.t, false), setTblMenu(null))}>
              <Plus size={14} weight="bold" /> New query
            </button>
            <button onClick={() => (showProps(tblMenu.t), setTblMenu(null))}>
              <Info size={14} weight="duotone" /> Properties
            </button>
            <button onClick={() => (openEr(), setTblMenu(null))}>
              <TreeStructure size={14} weight="duotone" /> ER diagram
            </button>

            <div className="ctxsep" />
            <button onClick={() => (copy(qname(tblMenu.t), "ชื่อตาราง"), setTblMenu(null))}>
              <CopyIcon size={14} weight="duotone" /> Copy name
            </button>
            <button onClick={() => (copyDdl(tblMenu.t), setTblMenu(null))}>
              <ClipboardText size={14} weight="duotone" /> Copy CREATE TABLE
            </button>

            <div className="ctxsep" />
            {tblMenu.t.kind === "table" && (
              <button
                className="bad"
                onClick={() => (askDanger(tblMenu.t, "truncate"), setTblMenu(null))}
              >
                <Eraser size={14} weight="duotone" /> Truncate — ล้างข้อมูลทั้งตาราง…
              </button>
            )}
            <button className="bad" onClick={() => (askDanger(tblMenu.t, "drop"), setTblMenu(null))}>
              <Trash size={14} weight="duotone" /> Drop {tblMenu.t.kind === "view" ? "view" : "table"}…
            </button>
          </div>
        </>
      )}

      {danger && (
        <div className="overlay">
          <div className="modal">
            <Close on={() => setDanger(null)} />
            <h3>
              {danger.op === "truncate" ? (
                <Eraser size={17} weight="duotone" />
              ) : (
                <Trash size={17} weight="duotone" />
              )}
              {danger.op === "truncate"
                ? "ล้างข้อมูลทั้งตาราง?"
                : `ลบ${danger.t.kind === "view" ? " view" : "ตาราง"}ทิ้ง?`}
            </h3>
            <p>
              {danger.op === "truncate"
                ? "ทุกแถวในตารางจะหายหมด โครงสร้างตารางยังอยู่ — กู้คืนไม่ได้"
                : "ทั้งโครงสร้างและข้อมูลจะหายหมด — กู้คืนไม่ได้"}
            </p>
            <div className="warn">
              <div>
                <b>
                  {danger.t.schema}.{danger.t.name}
                </b>
              </div>
              <div className="path">
                {danger.rows === null
                  ? "กำลังนับแถว…"
                  : `~${danger.rows.toLocaleString()} แถว (ประมาณจาก ANALYZE ล่าสุด)`}
              </div>
            </div>
            {danger.op === "drop" && danger.t.kind === "table" && (
              <label className="chk">
                <input
                  type="checkbox"
                  checked={cascade}
                  onChange={(e) => setCascade(e.target.checked)}
                />
                <span>
                  CASCADE — ลบ view / foreign key ของตารางอื่นที่ชี้มาที่นี่ไปด้วย
                </span>
              </label>
            )}
            <div className="modal-foot">
              <button className="btn sm" autoFocus onClick={() => setDanger(null)}>
                ยกเลิก
              </button>
              <HoldButton onClick={runDanger}>{danger.op === "truncate" ? "ล้างข้อมูล" : "ลบทิ้ง"}</HoldButton>
            </div>
          </div>
        </div>
      )}

      {erOpen && (
        <div className="overlay" onClick={() => setErOpen(false)}>
          <div className="modal ermodal" onClick={(e) => e.stopPropagation()}>
            <h3>
              <TreeStructure size={17} weight="duotone" /> ER diagram
              <button className="btn ghost sm" style={{ marginLeft: "auto" }} onClick={() => setErOpen(false)}>
                <X size={14} weight="bold" />
              </button>
            </h3>
            {edges === null ? (
              <div className="empty">
                <Spinner size={26} className="spin" />
                <div>กำลังอ่านความสัมพันธ์…</div>
              </div>
            ) : (
              <ErDiagram
                edges={edges}
                onOpen={(name) => {
                  const clean = name.replace(/"/g, "");
                  const [a, b] = clean.split(".");
                  openTable(
                    b ? { schema: a, name: b, kind: "table" } : { schema: "public", name: a, kind: "table" },
                  );
                  setErOpen(false);
                }}
              />
            )}
          </div>
        </div>
      )}

      {guard && (
        <div className="overlay" onClick={() => setGuard(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <Close on={() => setGuard(null)} />
            <h3>
              <ShieldWarning size={18} weight="duotone" /> ยืนยันก่อนรัน
            </h3>
            {guard.noWhere.length > 0 && (
              <div className="warn">
                <div>{[...new Set(guard.noWhere)].map((k) => k.toUpperCase()).join(" / ")} ไม่มี WHERE</div>
                <div className="path">จะโดนทุกแถวในตาราง ไม่ใช่แค่บางแถว</div>
              </div>
            )}
            {guard.prod && (
              <div className="warn">
                <div>กำลังแก้ข้อมูลบน PROD — {conns.find((c) => c.id === guard.conn)?.name}</div>
                <div className="path">เช็กให้แน่ใจว่าเลือก connection ถูกตัว</div>
              </div>
            )}
            <pre className="donesql">{guard.sql}</pre>
            <div className="modal-foot">
              <button className="btn sm" autoFocus onClick={() => setGuard(null)}>
                ยกเลิก
              </button>
              <HoldButton
                onClick={() => {
                  const g = guard;
                  setGuard(null);
                  run(g.id, g.sql, g.conn, { ok: true, log: g.log });
                }}
              >
                รันเลย
              </HoldButton>
            </div>
          </div>
        </div>
      )}

      {sessConn && (
        <SessionsView
          conn={sessConn}
          name={conns.find((c) => c.id === sessConn)?.name ?? ""}
          onClose={() => setSessConn("")}
        />
      )}

      {qOpen && (
        <div className="overlay" onClick={() => setQOpen(false)}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <Close on={() => setQOpen(false)} />
            <h3>
              <TerminalWindow size={17} weight="duotone" /> SQL ที่รัน
            </h3>
            <div className="qtabs">
              <button className={qTab === "ran" ? "on" : ""} onClick={() => setQTab("ran")}>
                ประวัติ <em>{ranLog.length.toLocaleString()}</em>
              </button>
              <button className={qTab === "saved" ? "on" : ""} onClick={() => setQTab("saved")}>
                <Star size={12} weight="fill" /> บันทึกไว้ <em>{saved.length.toLocaleString()}</em>
              </button>
            </div>
            <p>
              {qTab === "ran"
                ? "เก็บในเครื่องนี้ (ล่าสุด 500) · กดดาวเพื่อเก็บไว้ถาวร · ดับเบิลคลิก = เปิดในแท็บใหม่"
                : "query ที่กดดาวไว้ ไม่ถูกลบตามประวัติ · แก้ชื่อได้ · ดับเบิลคลิก = เปิดในแท็บใหม่"}
            </p>
            <div className="qsearch">
              <MagnifyingGlass size={14} />
              <input
                autoFocus
                placeholder="ค้นหา SQL หรือชื่อ connection… (หลายคำได้)"
                value={qSearch}
                onChange={(e) => setQSearch(e.target.value)}
              />
            </div>
            <div className="qlist">
              {(() => {
                const list: qh.Ran[] = qTab === "saved" ? saved : ranLog;
                const hits = qh.search(list, qSearch);
                if (!hits.length)
                  return (
                    <div className="hhint">
                      {list.length
                        ? "ไม่เจอ SQL ที่ตรงกับคำค้น"
                        : qTab === "saved"
                          ? "ยังไม่มี — กดดาวที่ประวัติ หรือปุ่มดาวข้าง Run (Ctrl+S)"
                          : "ยังไม่มีประวัติ — กด Run แล้ว SQL จะมาโผล่ที่นี่"}
                    </div>
                  );
                return hits.slice(0, 200).map((r) => (
                  <div key={r.id} className={"qrow" + (r.err ? " bad" : "")} onDoubleClick={() => openRan(r, true)}>
                    {"name" in r && (
                      <input
                        className="qname"
                        value={r.name as string}
                        onDoubleClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                        onChange={(e) => setSaved((sv) => sv.map((x) => (x.id === r.id ? { ...x, name: e.target.value } : x)))}
                      />
                    )}
                    <pre>{r.sql}</pre>
                    <div className="qmeta">
                      <span>{r.connName}</span>
                      <span>{when(r.at)}</span>
                      {r.err ? (
                        <span className="qerr" title={r.err}>
                          error
                        </span>
                      ) : (
                        <span>
                          {r.rows?.toLocaleString()} แถว · {r.ms} ms
                        </span>
                      )}
                      {r.n > 1 && <span>รัน {r.n} ครั้ง</span>}
                      <button
                        className={"btn sm star" + (qh.isSaved(saved, r) ? " on" : "")}
                        title={qh.isSaved(saved, r) ? "เอาออกจากที่บันทึกไว้" : "บันทึกไว้ใช้ซ้ำ"}
                        onClick={() => setSaved((sv) => qh.toggleSaved(sv, { ...r, id: uid() }))}
                      >
                        <Star size={13} weight={qh.isSaved(saved, r) ? "fill" : "regular"} />
                      </button>
                      <button className="btn sm" onClick={() => openRan(r, false)}>
                        ใส่แทนใน editor
                      </button>
                      <button className="btn sm" onClick={() => openRan(r, true)}>
                        แท็บใหม่
                      </button>
                    </div>
                  </div>
                ));
              })()}
            </div>
            {qTab === "ran" && ranLog.length > 0 && (
              <div className="modal-foot">
                <button
                  className={"btn sm" + (qClear ? " danger" : "")}
                  onClick={() => (qClear ? (setRanLog([]), setQClear(false)) : setQClear(true))}
                >
                  {qClear ? "กดอีกครั้งเพื่อล้าง" : "ล้างประวัติ SQL"}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {logOpen && (
        <div className="overlay" onClick={() => setLogOpen(false)}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <Close on={() => setLogOpen(false)} />
            <h3>
              <ClockCounterClockwise size={17} weight="duotone" /> ประวัติการแก้ไข
            </h3>
            <p>
              บันทึกเฉพาะคำสั่งที่ทำจากแอปนี้บนเครื่องนี้ เก็บไว้ในเครื่อง ไม่ได้เขียนอะไรลง
              database · {log.length} รายการ
            </p>

            {!log.length ? (
              <div className="warn">
                <div>ยังไม่มีประวัติ</div>
                <div className="path">
                  แก้ค่าในตาราง ลบแถว หรือ truncate/drop แล้วรายการจะมาโผล่ที่นี่
                </div>
              </div>
            ) : (
              <div className="histwrap">
                <div className="histlist">
                  {log.map((e) => (
                    <button
                      key={e.id}
                      className={
                        "histrow" + (logSel === e.id ? " on" : "") + (e.undone ? " done" : "")
                      }
                      onClick={() => setLogSel(e.id)}
                    >
                      <span className={"hkind k-" + e.kind}>{KIND[e.kind]}</span>
                      <span className="ht">
                        {e.table}
                        {e.column ? <em>.{e.column}</em> : null}
                        {e.sql ? <em> · {e.count?.toLocaleString()} แถว (SQL)</em> : null}
                        {e.cells ? <em> · {e.cells.length} ช่อง</em> : null}
                        {e.keyList ? <em> · {e.keyList.length} แถว</em> : null}
                      </span>
                      <span className="hw">
                        {e.undone ? "ย้อนแล้ว" : e.isRevert ? "เป็นการย้อน" : when(e.at)}
                      </span>
                    </button>
                  ))}
                </div>

                <div className="histdetail">
                  {(() => {
                    const e = log.find((x) => x.id === logSel);
                    if (!e)
                      return <div className="hhint">เลือกรายการทางซ้ายเพื่อดูว่าย้อนกลับแล้วจะเป็นแบบไหน</div>;
                    const plan = hist.revertPlan(e);
                    return (
                      <>
                        <div className="hmeta">
                          <b>{KIND[e.kind]}</b> {e.table}
                          <span>
                            {e.connName} · {when(e.at)}
                          </span>
                        </div>

                        {e.kind === "update" && (
                          <div className="diff">
                            <div className="drow ok">
                              <span className="dlab">ย้อนกลับไปเป็น</span>
                              <span className="dval">{hist.show(e.before)}</span>
                            </div>
                            <div className="drow bad">
                              <span className="dlab">ตอนนี้เป็น</span>
                              <span className="dval">{hist.show(e.after)}</span>
                            </div>
                            <div className="dkeys">
                              {(e.keys ?? []).map((k) => `${k.column} = ${hist.show(k.value)}`).join("  ·  ")}
                            </div>
                          </div>
                        )}

                        {e.cells && (
                          <div className="diff">
                            <div className="drow ok">
                              <span className="dlab">ย้อนกลับ {e.cells.length} ช่องเป็นค่าเดิม</span>
                            </div>
                            <div className="hrows">
                              <table className="csvprev">
                                <thead>
                                  <tr>
                                    <th>key</th>
                                    <th>คอลัมน์</th>
                                    <th>ค่าเดิม (ย้อนไปเป็น)</th>
                                    <th>ตอนนี้</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {e.cells.slice(0, 50).map((c, i) => (
                                    <tr key={i}>
                                      <td>{c.keys.map((k) => hist.show(k.value)).join(", ")}</td>
                                      <td>{c.column}</td>
                                      <td className={c.before === null ? "isnull" : ""}>{hist.show(c.before)}</td>
                                      <td className={c.after === null ? "isnull" : ""}>{hist.show(c.after)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}

                        {((e.kind === "delete" && e.sql) || (e.kind === "insert" && e.keyList)) && (
                          <div className="diff">
                            {e.sql && <pre className="donesql">{e.sql}</pre>}
                            {e.rows && e.rows.length > 0 && (
                              <>
                                <div className={"drow " + (e.kind === "insert" ? "bad" : "ok")}>
                                  <span className="dlab">
                                    {e.kind === "insert" ? "แถวที่เพิ่มไป — ย้อนกลับ = ลบทั้งหมดนี้" : "แถวที่จะใส่กลับเข้าไป"}
                                  </span>
                                  <span className="dval">{e.rows.length.toLocaleString()} แถว</span>
                                </div>
                                <div className="hrows">
                                  <table className="csvprev">
                                    <thead>
                                      <tr>
                                        {Object.keys(e.rows[0]).map((c) => (
                                          <th key={c}>{c}</th>
                                        ))}
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {e.rows.slice(0, 50).map((r, i) => (
                                        <tr key={i}>
                                          {Object.values(r).map((v, k) => (
                                            <td key={k} className={v === null ? "isnull" : ""}>
                                              {hist.show(v)}
                                            </td>
                                          ))}
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                  {e.rows.length > 50 && (
                                    <p className="csvskip">แสดง 50 จาก {e.rows.length.toLocaleString()} แถว</p>
                                  )}
                                </div>
                              </>
                            )}
                          </div>
                        )}

                        {(e.kind === "delete" || e.kind === "insert") && e.row && (
                          <div className="diff">
                            <div className={"drow " + (e.kind === "insert" ? "bad" : "ok")}>
                              <span className="dlab">
                                {e.kind === "insert" ? "แถวที่เพิ่มไป — ย้อนกลับ = ลบแถวนี้" : "แถวที่จะใส่กลับเข้าไป"}
                              </span>
                              <span className="dval">
                                {Object.keys(e.row).length} คอลัมน์
                                {e.kind === "insert" ? "" : e.partial ? " (เท่าที่ผลลัพธ์บนจอมี)" : " — ครบทั้งตาราง"}
                              </span>
                            </div>
                            <div className="hrow">
                              {Object.entries(e.row).map(([c, v]) => (
                                <div key={c} className="hcell">
                                  <span>{c}</span>
                                  <b className={v === null ? "isnull" : ""}>{hist.show(v)}</b>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {"reason" in plan ? (
                          <div className="warn">
                            <div>ย้อนกลับไม่ได้</div>
                            <div className="path">{plan.reason}</div>
                          </div>
                        ) : (
                          <>
                            <div className="hsql">{plan.summary}</div>
                            <button
                              className="btn primary sm"
                              disabled={busy}
                              onClick={() => revert(e)}
                              title="รันคำสั่งย้อนกลับทันที"
                            >
                              <ArrowCounterClockwise size={15} weight="bold" /> ย้อนกลับ
                            </button>
                          </>
                        )}
                      </>
                    );
                  })()}
                </div>
              </div>
            )}

            {log.length > 0 && (
              <div className="modal-foot">
                <button
                  className={"btn sm" + (clearArm ? " danger" : "")}
                  onClick={() => {
                    if (!clearArm) return setClearArm(true);
                    setLog([]);
                    setLogSel(null);
                    setClearArm(false);
                  }}
                  title="ลบเฉพาะประวัติในเครื่อง ไม่แตะข้อมูลใน database"
                >
                  {clearArm ? "กดอีกครั้งเพื่อล้างประวัติ" : "ล้างประวัติ"}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {confirmDel && (
        <div className="overlay" onClick={() => setConfirmDel(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <Close on={() => setConfirmDel(null)} />
            <h3>
              <Trash size={17} weight="duotone" /> ลบแถวนี้?
            </h3>
            <p>ลบแล้วกู้คืนไม่ได้</p>
            <div className="warn">
              <div>
                จาก <b>{target}</b>
              </div>
              <div className="path">
                {(rowKey ?? [])
                  .map((k) => `${k} = ${cellText(confirmDel[k])}`)
                  .join("  ·  ")}
              </div>
            </div>
            <div className="modal-foot">
              <button className="btn sm" onClick={() => setConfirmDel(null)}>
                ยกเลิก
              </button>
              <HoldButton onClick={doDelete}>
                ลบแถว
              </HoldButton>
            </div>
          </div>
        </div>
      )}

      {updatesOpen && (
        <div className="overlay" onClick={() => pct === null && setUpdatesOpen(false)}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <h3>
              <Confetti size={17} weight="duotone" /> อัปเดต
            </h3>
            <p>ตอนนี้ใช้ v{version}</p>

            {pct !== null ? (
              <div className="installing">
                <div className="ring">
                  <svg viewBox="0 0 44 44">
                    <circle cx="22" cy="22" r="19" className="track" />
                    <circle
                      cx="22"
                      cy="22"
                      r="19"
                      className="fill"
                      style={{ strokeDashoffset: 119.4 - (119.4 * pct) / 100 }}
                    />
                  </svg>
                  <b>{pct}%</b>
                </div>
                <div className="istext">
                  <b>{stage}</b>
                  <span>อย่าปิดโปรแกรมระหว่างนี้ — เดี๋ยวเปิดกลับมาเองอัตโนมัติ</span>
                </div>
              </div>
            ) : update ? (
              <div className="newver">
                <div>
                  มีเวอร์ชันใหม่ <b>v{update.version}</b>
                </div>
                <button className="btn primary sm" onClick={installUpdate}>
                  อัปเดตแล้วรีสตาร์ท
                </button>
              </div>
            ) : (
              <div className="uptodate">ใช้เวอร์ชันล่าสุดอยู่แล้ว</div>
            )}

            <div className="side-label" style={{ paddingLeft: 0 }}>
              ประวัติเวอร์ชัน
            </div>
            <div className="cols">
              {relErr && <div className="relrow">โหลดประวัติไม่ได้ — {relErr}</div>}
              {!relErr && rels === null && <div className="relrow">กำลังโหลด…</div>}
              {rels?.length === 0 && <div className="relrow">ยังไม่มี release</div>}
              {rels?.map((r) => (
                <div className="relrow" key={r.tag_name}>
                  <div className="reltop">
                    <b>{r.name || r.tag_name}</b>
                    <span>{r.published_at?.slice(0, 10)}</span>
                    {r.tag_name === `v${version}` && <i>ที่ใช้อยู่</i>}
                  </div>
                  {r.body?.trim() && <div className="relbody">{r.body.trim()}</div>}
                </div>
              ))}
            </div>

            <div className="modal-foot">
              <button className="btn sm" onClick={loadReleases}>
                <ArrowClockwise size={14} weight="bold" /> รีเฟรช
              </button>
              <button
                className="btn primary sm"
                onClick={() => setUpdatesOpen(false)}
                disabled={pct !== null}
              >
                ปิด
              </button>
            </div>
          </div>
        </div>
      )}

      {csvJob && <CsvModal job={csvJob} set={setCsvJob} run={runCsv} busy={busy} />}

      {syncOpen && (
        <SyncModal
          conns={conns.filter((c) => live[c.id])}
          live={live}
          first={activeConn}
          picked={picked}
          busy={busy}
          setBusy={setBusy}
          close={() => setSyncOpen(false)}
          done={(id) => loadMeta(id).catch(() => {})}
        />
      )}

      {truncOpen && (
        <TruncModal
          conns={conns}
          live={live}
          first={activeConn}
          busy={busy}
          setBusy={setBusy}
          close={() => setTruncOpen(false)}
          done={(id) => loadMeta(id).catch(() => {})}
          logIt={logIt}
        />
      )}

      {restoreFile && (
        <div className="overlay" onClick={() => setRestoreFile(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <Close on={() => setRestoreFile(null)} />
            <h3>
              <ArrowCounterClockwise size={17} weight="duotone" /> ยืนยันการ restore
            </h3>
            <p>คำสั่งทั้งไฟล์จะถูกรันเข้า database ที่เชื่อมต่ออยู่ตอนนี้</p>
            <div className="warn">
              <div>
                ปลายทาง <b>{conns.find((c) => c.id === activeConn)?.name}</b>
              </div>
              <div className="path">{restoreFile}</div>
              <div>
                ทั้งไฟล์รันใน transaction เดียว — พังกลางทางจะ rollback คืนทั้งหมด แต่ถ้าสำเร็จ
                ข้อมูลที่ไฟล์เขียนทับจะ<b> กู้คืนไม่ได้</b>
              </div>
            </div>
            <div className="modal-foot">
              <button className="btn sm" onClick={() => setRestoreFile(null)}>
                ยกเลิก
              </button>
              <button className="btn primary sm danger" onClick={doRestore}>
                รันไฟล์นี้
              </button>
            </div>
          </div>
        </div>
      )}

      {exportOpen && tab?.res && (
        <div className="overlay" onClick={() => setExportOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <Close on={() => setExportOpen(false)} />
            <h3>
              <DownloadSimple size={17} weight="duotone" /> Export ผลลัพธ์
            </h3>
            <p>
              {tab.res.rows.length.toLocaleString()} แถว · {tab.res.columns.length} คอลัมน์
            </p>
            <button
              className="pick"
              onClick={() => {
                setExportOpen(false);
                exportAs("xlsx");
              }}
            >
              <FileXls size={20} weight="duotone" />
              <div>
                <b>Excel (.xlsx)</b>
                <span>ตัวเลขเป็นตัวเลขจริง คำนวณต่อใน Excel ได้ · หัวตารางตรึงไว้</span>
              </div>
            </button>
            <button
              className="pick"
              onClick={() => {
                setExportOpen(false);
                exportAs("csv");
              }}
            >
              <DownloadSimple size={20} weight="duotone" />
              <div>
                <b>CSV</b>
                <span>UTF-8 พร้อม BOM — เปิดใน Excel อ่านภาษาไทยได้</span>
              </div>
            </button>
            <button
              className="pick"
              onClick={() => {
                setExportOpen(false);
                exportAs("sql");
              }}
            >
              <DownloadSimple size={20} weight="duotone" />
              <div>
                <b>SQL</b>
                <span>INSERT statements ของ {tab.source ?? tab.title}</span>
              </div>
            </button>
            <button
              className="pick"
              onClick={() => {
                setExportOpen(false);
                exportAs("json");
              }}
            >
              <BracketsCurly size={20} weight="duotone" />
              <div>
                <b>JSON</b>
                <span>array ของ object — คลิกขวาที่แถวเพื่อ export เฉพาะที่เลือก</span>
              </div>
            </button>
            <div className="modal-foot">
              <button className="btn sm" onClick={() => setExportOpen(false)}>
                ยกเลิก
              </button>
            </div>
          </div>
        </div>
      )}

      {props && (
        <div className="overlay" onClick={() => setProps(null)}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <Close on={() => setProps(null)} />
            <h3>
              <TableIcon size={17} weight="duotone" />
              {props.table.schema}.{props.table.name}
            </h3>
            <p>
              {props.data.columns.length} คอลัมน์ · ~
              {props.data.approx_rows.toLocaleString()} แถว (ประมาณ) · {props.data.size}
            </p>
            <div className="cols">
              <div className="colrow head">
                <span>column</span>
                <span>type</span>
                <span>null</span>
                <span>default</span>
              </div>
              {props.data.columns.map((c) => (
                <div className="colrow" key={c.name}>
                  <span>
                    {c.pk && "🔑 "}
                    {c.name}
                  </span>
                  <span className="ctype">{c.data_type}</span>
                  <span className={c.nullable ? "dimtext" : ""}>
                    {c.nullable ? "NULL" : "NOT NULL"}
                  </span>
                  <span className="dimtext" title={c.default}>
                    {c.default}
                  </span>
                </div>
              ))}
            </div>
            <div className="side-label" style={{ paddingLeft: 0 }}>
              ความสัมพันธ์ ({props.data.relations.length})
            </div>
            <div className="cols">
              {!props.data.relations.length && (
                <div className="relrow">ตารางนี้ไม่มี foreign key เชื่อมกับตารางไหน</div>
              )}
              {props.data.relations.map((r) => (
                <button
                  className="fkrow"
                  key={r.dir + r.name}
                  title={`เปิด ${r.other}`}
                  onClick={() => {
                    const [sc, nm] = r.other.replace(/"/g, "").split(".");
                    openTable(
                      nm
                        ? { schema: sc, name: nm, kind: "table" }
                        : { schema: "public", name: sc, kind: "table" },
                    );
                    setProps(null);
                  }}
                >
                  <span className={"fkdir " + r.dir}>{r.dir === "out" ? "→" : "←"}</span>
                  <span>
                    <b>{r.other}</b>
                    <em>{r.def}</em>
                  </span>
                </button>
              ))}
            </div>

            <div className="modal-foot">
              <button
                className="btn sm"
                onClick={() => {
                  navigator.clipboard?.writeText(
                    props.data.columns.map((c) => c.name).join(", "),
                  );
                  say("คัดลอกชื่อคอลัมน์แล้ว");
                }}
              >
                คัดลอกชื่อคอลัมน์
              </button>
              <button
                className="btn primary sm"
                onClick={() => {
                  openTable(props.table);
                  setProps(null);
                }}
              >
                SELECT ตารางนี้
              </button>
            </div>
          </div>
        </div>
      )}

      {working && <div className="loadbar" />}

      {connecting && (
        <div className="toast connecting">
          <Spinner size={15} className="spin" />
          กำลังเชื่อมต่อ {conns.find((c) => c.id === connecting)?.name}…
        </div>
      )}

      {notice && update && !updatesOpen && (
        <div className="upnotice" role="status">
          <Confetti size={20} weight="duotone" />
          <div>
            <b>มีเวอร์ชันใหม่ v{notice}</b>
            <span>ตอนนี้ใช้ v{version}</span>
          </div>
          <button
            className="btn primary sm"
            onClick={() => {
              setNotice(null);
              openUpdates();
            }}
          >
            ดูและอัปเดต
          </button>
          <button className="btn ghost sm" onClick={() => setNotice(null)} title="ไว้ทีหลัง">
            <X size={13} />
          </button>
        </div>
      )}

      {toast && !connecting && (
        <div className="toast">
          <Lightning size={14} weight="fill" />
          {toast}
        </div>
      )}
    </div>
  );
}
