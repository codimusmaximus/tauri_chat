#!/usr/bin/env python3
"""Deterministic test-fixture generator for the workspace panel.

Generates the three datasets described in docs/WORKSPACE_PANEL_TESTS.md:

  analyst/    sales.csv, sales.xlsx        — dataset exploration & cleaning
  forensics/  msgstore.db, contacts.json,
              call_log.csv, unknown.bin    — phone-app export investigation
  database/   webshop.db                   — SQL insight work

All data is synthetic (seeded RNG, fixed base timestamp) so re-running the
script reproduces byte-identical CSV/JSON and logically identical SQLite
files. Requires only the stdlib; sales.xlsx additionally needs openpyxl and
is skipped (with a warning) when it isn't importable.

Usage: python3 fixtures/generate.py
"""

from __future__ import annotations

import csv
import json
import random
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RNG = random.Random(47)
# Fixed epoch so output is reproducible: 2026-05-01 08:00 UTC.
BASE_TS = datetime(2026, 5, 1, 8, 0, 0, tzinfo=timezone.utc)


def ts(days: float = 0, minutes: float = 0) -> datetime:
    return BASE_TS + timedelta(days=days, minutes=minutes)


# --------------------------------------------------------------------------
# analyst/ — sales data with deliberate quality warts
# --------------------------------------------------------------------------

REGIONS = ["North", "South", "East", "West"]
PRODUCTS = [
    ("Thermal jacket", "Clothing", 1499.0),
    ("Hiking boots", "Footwear", 1899.0),
    ("Headlamp", "Equipment", 349.0),
    ("Sleeping bag", "Equipment", 1199.0),
    ("Trail socks 3pk", "Clothing", 199.0),
    ("Camping stove", "Equipment", 699.0),
    ("Water filter", "Equipment", 449.0),
    ("Rain poncho", "Clothing", 299.0),
    ("Trekking poles", "Equipment", 549.0),
    ("Wool base layer", "Clothing", 599.0),
]


def gen_analyst() -> None:
    out = ROOT / "analyst"
    out.mkdir(parents=True, exist_ok=True)

    rows: list[list[object]] = []
    for i in range(600):
        order_id = 10001 + i
        day = RNG.uniform(0, 30)
        product, category, unit_price = RNG.choice(PRODUCTS)
        qty = RNG.choice([1, 1, 1, 2, 2, 3, 4])
        region = RNG.choice(REGIONS)
        customer = f"C{RNG.randint(1, 180):04d}"

        # Deliberate warts the analyst use case is about finding:
        if i % 97 == 0:
            region = region.lower()            # inconsistent casing
        if i % 113 == 0:
            customer = ""                       # missing customer id
        if i % 151 == 0:
            qty = -qty                          # returns as negative qty
        total = round(qty * unit_price, 2)
        if i == 333:
            total = round(total * 100, 2)       # one obviously broken total

        rows.append(
            [
                order_id,
                ts(days=day).strftime("%Y-%m-%d"),
                region,
                product,
                category,
                qty,
                f"{unit_price:.2f}",
                f"{total:.2f}",
                customer,
            ]
        )

    # Three exact duplicate rows (double-submitted orders).
    for src in (50, 200, 410):
        rows.append(list(rows[src]))

    header = [
        "order_id",
        "order_date",
        "region",
        "product",
        "category",
        "quantity",
        "unit_price",
        "total_nok",
        "customer_id",
    ]
    with (out / "sales.csv").open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)
    print(f"wrote analyst/sales.csv ({len(rows)} rows)")

    try:
        from openpyxl import Workbook
    except ImportError:
        print("WARNING: openpyxl not importable — skipped analyst/sales.xlsx")
        return

    wb = Workbook()
    ws_orders = wb.active
    ws_orders.title = "Orders"
    ws_orders.append(header)
    for r in rows:
        ws_orders.append(r)

    ws_products = wb.create_sheet("Products")
    ws_products.append(["product", "category", "unit_price", "supplier"])
    for name, category, price in PRODUCTS:
        ws_products.append([name, category, price, RNG.choice(["Fjellsport AS", "NordicGear", "UteUtstyr"])])

    ws_targets = wb.create_sheet("Targets")
    ws_targets.append(["region", "quarter", "target_nok"])
    for region in REGIONS:
        for q in ("Q1", "Q2", "Q3", "Q4"):
            ws_targets.append([region, q, RNG.randint(80, 240) * 1000])

    wb.save(out / "sales.xlsx")
    print("wrote analyst/sales.xlsx (sheets: Orders, Products, Targets)")


# --------------------------------------------------------------------------
# forensics/ — synthetic messaging-app export
# --------------------------------------------------------------------------

CONTACTS = [
    (1, "Owner (this device)", "+47 900 00 001"),
    (2, "Jonas Berg", "+47 900 00 002"),
    (3, "Mia Sletten", "+47 900 00 003"),
    (4, "Erik Voll", "+47 900 00 004"),
    (5, "Kari Moen", "+47 900 00 005"),
    (6, "Ukjent nummer", "+47 900 00 006"),
]

GROUP_LINES = [
    (2, "Fisketuren står fortsatt lørdag?"),
    (1, "Ja, drar fra kaia kl 06"),
    (3, "Jeg tar med kaffe og vafler"),
    (4, "Noen som har ekstra sluk? Mistet hele boksen"),
    (1, "Har en eske du kan få"),
    (2, "Værmeldingen ser grei ut, litt vind fra vest"),
    (3, "Hvem sin båt tar vi?"),
    (1, "Min, den er klar"),
    (4, "Topp. Jeg ordner bensin"),
    (5, "Kan jeg slenge meg med? Lenge siden sist"),
    (2, "Klart, plass til fem"),
    (1, "Da er vi fulltallige. Kaia 06:00"),
]

DM_LINES = [
    (6, "Hei, er båten fortsatt til salgs?"),
    (1, "Ja, 85 000, nyservet motor"),
    (6, "Kan gå 80 kontant, henter i helgen"),
    (1, "78 er smertegrensen oppover, 82 møtes vi på?"),
    (6, "80. Siste tilbud"),
    (1, "Ok. Lørdag etter kl 14"),
    (6, "Sender adresse her"),
    (6, "Strandveien 14, bakerst på brygga"),
]


def gen_forensics() -> None:
    out = ROOT / "forensics"
    out.mkdir(parents=True, exist_ok=True)

    db_path = out / "msgstore.db"
    db_path.unlink(missing_ok=True)
    con = sqlite3.connect(db_path)
    cur = con.cursor()
    cur.executescript(
        """
        CREATE TABLE contacts (
          id INTEGER PRIMARY KEY,
          display_name TEXT NOT NULL,
          msisdn TEXT
        );
        CREATE TABLE chats (
          id INTEGER PRIMARY KEY,
          title TEXT,
          is_group INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE chat_members (
          chat_id INTEGER NOT NULL REFERENCES chats(id),
          contact_id INTEGER NOT NULL REFERENCES contacts(id)
        );
        CREATE TABLE messages (
          id INTEGER PRIMARY KEY,
          chat_id INTEGER NOT NULL REFERENCES chats(id),
          sender_id INTEGER NOT NULL REFERENCES contacts(id),
          ts_utc TEXT NOT NULL,
          body TEXT,
          deleted INTEGER NOT NULL DEFAULT 0,
          attachment_path TEXT
        );
        """
    )
    cur.executemany("INSERT INTO contacts VALUES (?,?,?)", CONTACTS)
    cur.execute("INSERT INTO chats VALUES (1, 'Fisketuren 2026', 1)")
    cur.execute("INSERT INTO chats VALUES (2, NULL, 0)")
    cur.executemany(
        "INSERT INTO chat_members VALUES (?,?)",
        [(1, c) for c in (1, 2, 3, 4, 5)] + [(2, 1), (2, 6)],
    )

    msg_id = 1
    for offset, (sender, body) in enumerate(GROUP_LINES):
        cur.execute(
            "INSERT INTO messages VALUES (?,?,?,?,?,0,NULL)",
            (msg_id, 1, sender, ts(days=1, minutes=offset * 7).isoformat(), body),
        )
        msg_id += 1
    for offset, (sender, body) in enumerate(DM_LINES):
        # Two of the DM messages are flagged deleted — recoverable rows are
        # the interesting part of the forensics use case.
        deleted = 1 if offset in (6, 7) else 0
        cur.execute(
            "INSERT INTO messages VALUES (?,?,?,?,?,?,NULL)",
            (msg_id, 2, sender, ts(days=3, minutes=offset * 11).isoformat(), body, deleted),
        )
        msg_id += 1
    # One deleted attachment-only message in the group chat.
    cur.execute(
        "INSERT INTO messages VALUES (?,1,2,?,NULL,1,'media/IMG_2204.jpg')",
        (msg_id, ts(days=1, minutes=95).isoformat()),
    )
    con.commit()
    con.close()
    print(f"wrote forensics/msgstore.db ({msg_id} messages, 2 chats)")

    contacts_json = [
        {"name": name, "number": number, "in_db": True}
        for _, name, number in CONTACTS
    ] + [
        {"name": "Verksted Brygga", "number": "+47 900 00 007", "in_db": False},
    ]
    (out / "contacts.json").write_text(
        json.dumps(contacts_json, indent=2, ensure_ascii=False) + "\n"
    )
    print("wrote forensics/contacts.json")

    with (out / "call_log.csv").open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["ts_utc", "number", "direction", "duration_s"])
        for i in range(40):
            number = RNG.choice([n for _, _, n in CONTACTS[1:]])
            w.writerow(
                [
                    ts(days=RNG.uniform(0, 6)).isoformat(),
                    number,
                    RNG.choice(["in", "out", "missed"]),
                    RNG.choice([0, 12, 34, 67, 145, 310, 622]),
                ]
            )
    print("wrote forensics/call_log.csv (40 rows)")

    # 4 KiB of seeded bytes with no recognizable magic: hex-viewer material.
    blob_rng = random.Random(4747)
    (out / "unknown.bin").write_bytes(bytes(blob_rng.randrange(256) for _ in range(4096)))
    print("wrote forensics/unknown.bin (4096 bytes)")


# --------------------------------------------------------------------------
# database/ — webshop SQLite for SQL insight work
# --------------------------------------------------------------------------


def gen_database() -> None:
    out = ROOT / "database"
    out.mkdir(parents=True, exist_ok=True)
    db_path = out / "webshop.db"
    db_path.unlink(missing_ok=True)
    con = sqlite3.connect(db_path)
    cur = con.cursor()
    cur.executescript(
        """
        CREATE TABLE customers (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          city TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE products (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          category TEXT NOT NULL,
          price_nok REAL NOT NULL
        );
        CREATE TABLE orders (
          id INTEGER PRIMARY KEY,
          customer_id INTEGER NOT NULL REFERENCES customers(id),
          ordered_at TEXT NOT NULL,
          shipped_at TEXT
        );
        CREATE TABLE order_items (
          order_id INTEGER NOT NULL REFERENCES orders(id),
          product_id INTEGER NOT NULL REFERENCES products(id),
          quantity INTEGER NOT NULL,
          unit_price_nok REAL NOT NULL
        );
        CREATE INDEX idx_orders_customer ON orders(customer_id);
        CREATE VIEW order_totals AS
          SELECT o.id AS order_id, o.customer_id, o.ordered_at,
                 SUM(oi.quantity * oi.unit_price_nok) AS total_nok
          FROM orders o JOIN order_items oi ON oi.order_id = o.id
          GROUP BY o.id;
        """
    )

    cities = ["Oslo", "Bergen", "Trondheim", "Tromsø", "Stavanger", "Kristiansand"]
    first = ["Anne", "Bjørn", "Cecilie", "David", "Eva", "Finn", "Grete", "Hans", "Ida", "Jon"]
    last = ["Hansen", "Olsen", "Berg", "Strand", "Moe", "Lund", "Vik", "Dahl"]
    for cid in range(1, 201):
        cur.execute(
            "INSERT INTO customers VALUES (?,?,?,?)",
            (
                cid,
                f"{RNG.choice(first)} {RNG.choice(last)}",
                RNG.choice(cities),
                ts(days=-RNG.uniform(30, 400)).strftime("%Y-%m-%d"),
            ),
        )
    for pid, (name, category, price) in enumerate(PRODUCTS, start=1):
        cur.execute("INSERT INTO products VALUES (?,?,?,?)", (pid, name, category, price))
    # A few products with no sales at all (insight: dead stock).
    cur.execute("INSERT INTO products VALUES (11, 'Avalanche beacon', 'Equipment', 3499.0)")
    cur.execute("INSERT INTO products VALUES (12, 'Ski wax kit', 'Equipment', 249.0)")

    oid = 0
    for _ in range(1200):
        oid += 1
        ordered = ts(days=-RNG.uniform(0, 180))
        shipped = (
            None
            if RNG.random() < 0.06  # ~6% never shipped (insight: stuck orders)
            else (ordered + timedelta(days=RNG.uniform(0.5, 5))).strftime("%Y-%m-%d")
        )
        cur.execute(
            "INSERT INTO orders VALUES (?,?,?,?)",
            (oid, RNG.randint(1, 200), ordered.strftime("%Y-%m-%d"), shipped),
        )
        for _ in range(RNG.choice([1, 1, 2, 2, 3, 4])):
            pid = RNG.randint(1, 10)
            cur.execute(
                "INSERT INTO order_items VALUES (?,?,?,?)",
                (oid, pid, RNG.choice([1, 1, 2, 3]), PRODUCTS[pid - 1][2]),
            )
    con.commit()
    con.close()
    print(f"wrote database/webshop.db (200 customers, {oid} orders)")


# --------------------------------------------------------------------------
# images/ — deterministic JPEGs for vision/sub-agent tests
# --------------------------------------------------------------------------
# Distinct simple shapes so a vision model's description is trivially
# verifiable. Needs Pillow (like openpyxl above: optional, skipped with a
# warning when not importable).

WHITE = (255, 255, 255)


def gen_images() -> None:
    try:
        from PIL import Image
    except ImportError:
        print("WARNING: Pillow not importable — skipped images/")
        return

    out = ROOT / "images"
    out.mkdir(parents=True, exist_ok=True)
    s = 192
    c = s // 2

    def red_circle(x, y):
        return (220, 30, 30) if (x - c) ** 2 + (y - c) ** 2 <= (s // 3) ** 2 else WHITE

    def blue_square(x, y):
        return (30, 60, 220) if s // 4 <= x < 3 * s // 4 and s // 4 <= y < 3 * s // 4 else WHITE

    def green_triangle(x, y):
        # Upward triangle: apex top-center, base at the bottom.
        top, bottom = s // 6, 7 * s // 8
        return (20, 160, 60) if top <= y < bottom and abs(x - c) <= (y - top) * 0.55 else WHITE

    def yellow_stripes(x, y):
        return (240, 200, 20) if (y // (s // 8)) % 2 == 0 else (20, 20, 20)

    def purple_dots(x, y):
        g = s // 4
        return (140, 40, 180) if (x % g - g // 2) ** 2 + (y % g - g // 2) ** 2 <= (g // 4) ** 2 else WHITE

    def orange_gradient(x, y):
        t = x / (s - 1)
        return (int(255 * t), int(120 * t), 0)

    # Neutral numbered names: the filename must not leak the content, so a
    # vision test can't be passed by reading the path.
    shapes = {
        "img_01.jpg": red_circle,
        "img_02.jpg": blue_square,
        "img_03.jpg": green_triangle,
        "img_04.jpg": yellow_stripes,
        "img_05.jpg": purple_dots,
        "img_06.jpg": orange_gradient,
    }
    for name, fn in shapes.items():
        img = Image.new("RGB", (s, s))
        img.putdata([fn(x, y) for y in range(s) for x in range(s)])
        img.save(out / name, "JPEG", quality=90)
    print(f"wrote images/ ({len(shapes)} JPEGs, {s}x{s})")


if __name__ == "__main__":
    gen_analyst()
    gen_forensics()
    gen_database()
    gen_images()
