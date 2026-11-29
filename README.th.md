<div align="center">

# MarkDB

**SQL client ที่เบาและเร็ว สำหรับ PostgreSQL, Amazon Redshift, MySQL / MariaDB และ SQLite**

[![release](https://img.shields.io/github/v/release/thanadon-dev/markdb?style=flat-square&color=222)](https://github.com/thanadon-dev/markdb/releases/latest)
[![downloads](https://img.shields.io/github/downloads/thanadon-dev/markdb/total?style=flat-square&color=222)](https://github.com/thanadon-dev/markdb/releases)
![platform](https://img.shields.io/badge/Windows-x64-222?style=flat-square)
![stack](https://img.shields.io/badge/Tauri_v2_·_Rust_·_React-222?style=flat-square)

[ดาวน์โหลดเวอร์ชันล่าสุด](https://github.com/thanadon-dev/markdb/releases/latest)

[English](README.md) · **ภาษาไทย**

</div>

---

## ทำไมต้อง MarkDB

ตัวติดตั้งไม่ถึง 5 MB เปิดเร็ว กินแรมน้อย เพราะใช้ Tauri (WebView ของระบบ + Rust) แทน Electron หรือ Java

| | ไบนารี | แรม |
|---|---|---|
| **MarkDB** | **~8.7 MB** | **~25 MB** |
| pgAdmin | ~250 MB | ~400 MB |
| DBeaver | ~500 MB | ~700 MB |

## รองรับ

| Database | สถานะ |
|---|---|
| PostgreSQL 12+ | ครบทุกฟีเจอร์ |
| Amazon Redshift | เลือกตอนสร้าง connection ตั้งพอร์ตและ SSL ให้เอง (บางฟีเจอร์ยังไม่รองรับ ดูด้านล่าง) |
| MySQL 5.7+ / MariaDB | ดูตาราง รัน query แก้ข้อมูล ER diagram query plan session ยังไม่มี backup / import CSV / sync |
| SQLite | เปิดไฟล์ `.db` ดูตาราง รัน query แก้ข้อมูล ER diagram query plan ยังไม่มี backup / import CSV / sync |

## ฟีเจอร์

**แก้ข้อมูล**
- แก้ค่าใน cell ได้เลย: ดับเบิลคลิกแล้วกด `Enter` ระบบอัปเดตผ่าน primary key ใน transaction และเช็คว่าโดนแถวเดียวพอดี
- แถวว่างท้ายตารางสำหรับเพิ่มข้อมูล: กด `Tab` แล้วระบบเติม uuid, เวลาปัจจุบัน และค่า default ให้
- วางข้อมูลจาก Excel หรือ Google Sheets ลงช่วง cell ที่เลือก หรือลงแถวใหม่
- ย้อนการแก้ การเพิ่มแถว และ DELETE ได้จากประวัติการเปลี่ยนแปลง

**เขียน SQL**
- Autocomplete รู้จักชื่อตาราง คอลัมน์ของตารางใน `FROM` และค่าที่มีจริงในคอลัมน์ตอนพิมพ์ `where col = '`
- ประวัติ SQL ที่รันไปแล้ว ค้นหาได้ (`Ctrl+H`) กดดาว (หรือ `Ctrl+S` ใน editor) เพื่อเก็บ query ที่ใช้บ่อยไว้พร้อมตั้งชื่อ
- กรองจาก cell ได้ด้วยการคลิกขวา (เท่ากับ, ไม่เท่ากับ, มีคำนี้, เป็น NULL) และแบ่งหน้า หรือ order by จากหัวคอลัมน์
- ช่องค้นหาเหนือผลลัพธ์มี 2 โหมด: Search ค้นคำในแถวที่โหลดมาแล้ว, Query พิมพ์เงื่อนไข where เช่น `key = '123'` แล้วรันใหม่
- แผง Value ดูค่าเต็มของ cell ที่เลือก JSON จัดรูปและใส่สีให้
- หัวคอลัมน์มีป้าย type แยกสี และ sidebar เป็นต้นไม้ schema → Tables / Views → ตาราง → คอลัมน์พร้อม type
- รันหลายคำสั่งพร้อมกันแล้วสลับดูผลของแต่ละคำสั่งได้
- จัดรูป SQL (`Shift+Alt+F`) ตามชนิดของ database
- AI ช่วยเขียนและแก้ SQL ที่ error ผ่าน [Claude Code](https://claude.com/claude-code) หรือ [Codex CLI](https://github.com/openai/codex) ที่ login ไว้ในเครื่อง เลือก model ของ Claude ได้ทุกรุ่น (ค่าเริ่มต้นคือ Haiku) หรือ model ของ Codex ได้ทุกรุ่นที่ Codex CLI ในเครื่องรองรับ (อ่านรายชื่อจาก CLI) ตัวแอปไม่ต้องเก็บ API key

**กันพลาด**
- ติดป้าย Production หรืออ่านอย่างเดียวให้แต่ละ connection ได้ บน Postgres ใช้ read-only transaction บังคับที่ระดับ session
- เตือนก่อนรันคำสั่งเขียนบน PROD และ `UPDATE` / `DELETE` ที่ไม่มี `WHERE`
- ก่อนลบหรือ drop ต้องรอ 3 วินาทีก่อนกดยืนยัน

**เครื่องมือ**
- Query plan (`Ctrl+E`) แบบต้นไม้ กด Explain Analyze เพื่อรันจริงจับเวลา (อยู่ใน transaction แล้ว rollback เสมอ) ไฮไลต์ขั้นที่ช้าที่สุด และเตือนจุดที่อ่านทั้งตารางหรือประมาณจำนวนแถวพลาด
- ดู session ว่าใครต่ออยู่ ใครรอ lock และใครถือ lock ไว้ ยกเลิก query หรือตัด session ได้
- กราฟแท่งหรือเส้นจากผลลัพธ์
- ER diagram ที่อ่าน foreign key ทั้ง database
- Backup และ restore ทั้ง database เป็นไฟล์ `.sql` เดียว โดยไม่ต้องมี `pg_dump`
- Sync ตารางข้าม connection (เช่น dev ไป uat) ทั้งโครงสร้างและข้อมูล หรือเฉพาะคอลัมน์ที่เลือก
- Export ผลลัพธ์เป็น Excel (`.xlsx` ตัวเลขยังเป็นตัวเลข), CSV, SQL หรือ JSON และ import CSV หรือ SQL (CSV เป็น UTF-8 + BOM เปิดใน Excel แล้วอ่านภาษาไทยได้)

**ใช้งานทั่วไป**
- password ของ connection เก็บใน Windows Credential Manager ไม่ได้เก็บในที่เก็บข้อมูลของแอป
- ต่อผ่าน SSH tunnel (bastion / jump host) ด้วย password หรือ private key จำ host key ของ server ตั้งแต่ต่อครั้งแรกแล้วตรวจทุกครั้ง
- จัดกลุ่ม connection ตาม host ให้อัตโนมัติ ตั้งชื่อกลุ่มเองหรือพับเก็บได้ ส่งรายการ connection ให้คนในทีมเป็นไฟล์ได้ (ไม่มี password ติดไปด้วย)
- ธีมมืดและสว่าง หรือให้เปลี่ยนตาม Windows
- ตารางหลักพันแถวเลื่อนลื่นเพราะ virtualize grid
- อัปเดตตัวเองเมื่อมีเวอร์ชันใหม่

## ติดตั้ง

ดาวน์โหลด `MarkDB_x.y.z_x64-setup.exe` จาก [Releases](https://github.com/thanadon-dev/markdb/releases/latest) แล้วติดตั้ง

> ใช้ได้บน Windows x64 ที่มี WebView2 (Windows 11 และ Windows 10 ที่อัปเดตแล้วมีมาให้)
> ตัวติดตั้งยังไม่ได้ code sign จึงมี SmartScreen เตือนตอนเปิดครั้งแรก ให้กด More info แล้วกด Run anyway

## ข้อจำกัดที่ควรรู้

- backup ยังไม่รวม trigger, function, extension, GRANT และ partition
- Redshift ยัง backup ทั้ง database ไม่ได้ import CSV ใช้ INSERT แทน `COPY` และโหมดอ่านอย่างเดียวบังคับแค่ในแอป
- MySQL / SQLite: ยังไม่มี backup ทั้ง database, import CSV และ sync ตาราง การแก้ค่าใน cell ต้องมี primary key (Postgres ใช้ unique index แทนได้)
- ตัวติดตั้งตอนนี้มีแค่ Windows x64 โค้ด build บน macOS และ Linux ได้แล้ว แต่ยังไม่ได้ปล่อยและยังไม่ได้ทดสอบ

## พัฒนา

ต้องมี [Node.js](https://nodejs.org) 22.18+ (เทสต์รันไฟล์ `.ts` ตรง ๆ), [Rust](https://rustup.rs) stable และ [สิ่งที่ Tauri ต้องใช้บน Windows](https://v2.tauri.app/start/prerequisites/)

```bash
npm install
npm run tauri dev      # เปิดแอปแบบ dev (hot reload)
npm run tauri build    # build ตัวติดตั้ง → src-tauri/target/release/bundle/
```

### เทสต์

```bash
npm test                                   # เทสต์ฝั่ง TypeScript (node --test)
cd src-tauri && cargo test                 # เทสต์ฝั่ง Rust
# เทสต์ที่ต้องต่อ Postgres จริง (ใช้ DB ทิ้งได้เท่านั้น เพราะเทสต์สร้างและลบตาราง)
MARKDB_TEST_PG=postgres://user:pass@localhost:5432/db cargo test -- --ignored
```

### โครงสร้าง

| ไฟล์ | หน้าที่ |
|---|---|
| `src-tauri/src/lib.rs` | คำสั่งที่คุยกับ DB ทั้งหมด (sqlx) |
| `src-tauri/src/sync.rs` | sync ตารางข้าม connection |
| `src-tauri/src/other.rs` | SQLite และ MySQL / MariaDB |
| `src-tauri/src/tunnel.rs` | SSH tunnel |
| `src-tauri/src/ai.rs` | เรียก `claude` หรือ `codex` CLI สำหรับ AI |
| `src/App.tsx` | UI |
| `src/*.ts` | logic ล้วนที่เทสต์ได้ เช่น ตัดคำสั่ง SQL (`sqlsplit`), เติม where/order/limit (`sqltail`), กันพลาด (`guard`), ประวัติ (`history`, `queries`) |
| `src/styles.css` | ธีม |

## การร่วมพัฒนา

ยินดีรับ issue และ pull request อ่านวิธีตั้งเครื่อง แนวทางเขียนโค้ด และขั้นตอนส่ง PR ได้ที่ [CONTRIBUTING.md](CONTRIBUTING.md)
พบช่องโหว่ด้านความปลอดภัย อย่าเปิดเป็น issue สาธารณะ ให้แจ้งตาม [SECURITY.md](SECURITY.md)

## License

[MIT](LICENSE)
