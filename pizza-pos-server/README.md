# Pizza POS Server (Step 1)

## Setup (cashier PC, one time)
1. Install Node.js LTS from nodejs.org
2. In this folder run:  `npm install`
3. Start:  `npm start`
4. Console shows addresses like `http://192.168.1.10:3000`; open that on phones/tablets on the same Wi-Fi.
   Give this PC a fixed IP in the router settings.

Data is stored in `pizza.db` (copy this file daily as a backup).

## Test with curl
Create an order:
curl -X POST http://localhost:3000/api/orders -H "Content-Type: application/json" -d '{"type":"dine-in","table_no":"5","items":[{"name":"Fajita","size":"Large","qty":2},{"name":"Cold Drink","size":"Regular","qty":2}]}'

Kitchen marks it:   PATCH /api/orders/1/status   {"status":"preparing"} then {"status":"ready"}
Cashier pays:       POST  /api/orders/1/pay      {"amount":3240,"method":"cash"}
Today's report:     GET   /api/reports/summary?from=2026-10-01&to=2026-10-03   (manager; needs login token)

## Kitchen screen
Open `http://SERVER_IP:3000/kitchen.html` on the kitchen tablet/TV browser. New orders appear with a beep. Buttons: Start cooking, Mark ready, Handed over.

## Cashier screen
Open `http://SERVER_IP:3000/cashier.html`. Tap items to build an order (dine-in / takeaway / delivery), add discount, press Place order (goes to kitchen instantly and prints a slip). "Today's orders" tab: take payment (change is calculated), print receipt, mark served, cancel unpaid orders.
Printing uses the browser print dialog for now (works with any USB/Windows printer). Direct thermal-printer support comes later.

## Waiter phones (home-screen app)
1. Phone on shop Wi-Fi, open `http://SERVER_IP:3000/cashier.html` in Chrome (Android) or Safari (iPhone).
2. Chrome: menu (3 dots) > "Add to Home screen" / "Install app". Safari: Share > "Add to Home Screen".
3. Opens full screen like an app. On phones a "View order" bar appears at the bottom once items are added.
Note: browsers only allow offline-cached PWAs on HTTPS, so there is no service worker here. This is fine: the page always loads from the shop server on the LAN.
Tip: set a fixed IP for the server PC, or the home-screen shortcut will break when the IP changes.

## Thermal printers (kitchen slip + bill)
Works with any network/LAN ESC/POS thermal printer (port 9100, e.g. Xprinter, Epson TM series with LAN).
1. Plug the printer into the router (or use its Wi-Fi) and print its self-test page to see its IP. Set a fixed IP for it.
2. Cashier screen > **Printers**: enter the kitchen printer IP and/or bill printer IP, paper width, shop name.
3. Press **Test kitchen** / **Test bill**, then Save.
4. With "automatic" ticked, every new order prints a kitchen slip (big order number, items, notes) instantly, even if no screen is open.
Bills are always available from Today's orders > Print. If no printer IP is set, the browser print dialog is used instead.
Limits: slips are English/numbers only (printers' built-in text mode has no Urdu). USB-only or Bluetooth printers are not supported here, only LAN ones.
Settings are stored in `printers.json`.

## Daily backup
Automatic: every day at the set time (default 04:00) a safe copy of `pizza.db` is saved to the `backups` folder, even while orders are being taken. If the PC was off at that time, the backup is made as soon as the server starts. Copies older than 14 days are deleted automatically (only files named `pizza-DATE_TIME.db`).
Cashier screen > **Backup**: change time/days, add a second folder (USB drive such as `E:\pizza-backups`; if the drive is unplugged the main copy is still saved and a warning is shown), press **Backup now**, or **Download** any copy to your phone/PC.
Restore: stop the server (close the black window), copy the backup over `pizza.db`, delete `pizza.db-wal` and `pizza.db-shm` if present, start the server again.
Settings are stored in `backup.json`. A USB copy protects you from a dead PC disk. Also copy the folder to a phone or another PC now and then.

## Menu editor
Cashier screen > **Menu** (or `http://SERVER_IP:3000/menu.html`). Add items, change names/categories/prices, add or remove sizes (one "Regular" row for single-size items), hide items that are sold out or seasonal (they can be shown again). Changes reach every cashier/waiter screen instantly. Old orders and bills keep the price they were sold at.

## Staff login, PIN and roles (Step 8)
Every screen now needs a login. First start: the login page asks you to create the **owner (manager)** name and PIN. Then **Staff** (cashier screen header, managers only) lets you add people:
| Role | Can do |
|---|---|
| Waiter | take orders, mark served, print bill. No discount, no payment |
| Cashier | + take payment, cancel unpaid orders, discount up to a limit (default 10%, change under Staff > Rules) |
| Kitchen | kitchen screen only (log in once on the kitchen tablet) |
| Manager | everything: menu, printers, backup, reports, staff, any discount, cancel paid orders |
- Login: tap your name, enter PIN (4 to 6 digits). PINs are stored only as salted hashes.
- 5 wrong PINs: that device waits 1 minute. Logged out after 12 hours of no use, and immediately if the PIN is changed or the person is removed.
- Staff > **Activity log**: who logged in, took orders, gave payments, changed the menu/settings, with time. 
- There is always at least one active manager (cannot remove or demote the last one).
- Forgot the manager PIN? Stop the server, open `pizza.db` with any SQLite tool and run `DELETE FROM staff;` then start again: the setup screen returns (orders and menu are not touched). Old sessions end automatically.
- The activity log deletes entries older than one year by itself (at server start and every 24 hours).
- On a shared PC, press **Log out** when you leave. The kitchen tablet can stay logged in.

## Reports and cash drawer (Step 9)
**Reports** (managers): cashier screen > Reports. Today, yesterday, this week (Monday start), this month, last 7/30 days or any dates. Shows sales, orders, average order, discounts, money received (cash / card / Easypaisa / bank), not paid yet, cancelled orders, day by day, order type, best sellers, busy hours, per staff member. **Print** button for a paper copy.
**Download for Excel (Step 21):** four buttons under the date chips give a CSV for the period on screen: *Daily totals* (sales, discounts, delivery charges, money received per method, refunds), *Orders* (one row per order, cancelled ones marked "Counts in sales: No"), *Items sold* (one row per item) and *Payments* (every payment, refunds as negative amounts). Open the file in Excel or Google Sheets; Urdu names show correctly. On the Android app the file opens in the phone's browser to download. Manager only, and each download is written to the Activity log.
Money received comes from a payments ledger: change given back to the customer is not counted as sales money. Orders paid before this update are added to the ledger automatically.

**Cash drawer** (cashier + manager): cashier screen > Cash.
1. Morning: **Open the day** with the cash you start with.
2. During the day: add **cash out** (gas, rider fuel...) or **cash in** with a reason.
3. Night: count the cash, enter it, **Close the day**. The system compares it with: opening + cash sales + cash in - cash out. Card/Easypaisa/bank money is kept apart.
Cashiers count blind (they do not see the expected figure until closing). Managers see it any time, plus the last 14 days of closings (short/extra). A manager can reopen a closed day. Closing with orders still in the kitchen asks for confirmation.

**Shops open after midnight:** Staff > Rules > "The shop's day changes at" (for example 5:00 am). Orders, order numbers, reports and cash closing then follow that business day. Change it only when no orders are open.

## Editing orders, split payment, refunds (Step 10)
- **Edit an order** after it was placed: cashier screen > Today's orders > **Edit**. Add items, change notes/table, change quantities. Allowed while the order is new / preparing / ready / served (not completed or cancelled). The kitchen gets a double beep, a red **CHANGED** box (added / less / removed lines), a **NEW** mark on added lines, and (if the kitchen printer is set) an **ORDER CHANGED** slip with the full order. The kitchen taps **Seen** (or starts/finishes the order) to clear the marks. Adding to a ready/served order sends it back to *preparing*.
- Waiters can only **add** items and change notes. Reducing or removing items and changing the discount needs a cashier (within the discount limit) or manager. The total can never go below what the customer already paid.
- **Kitchen slip** button: prints the kitchen slip again (marked REPRINT, written to the activity log).
- **Split payment:** in Take payment press "+ Split with another method" (cash + card, etc.). Only cash can give change; card / Easypaisa / bank amounts cannot be more than what is due.
- **Refund / cancel** (managers): button on any order that holds money. Give back part (by the method that was paid) or tick "Also cancel this order". A reason is required. A paid order can no longer be cancelled without a refund. Refunds reduce "money received" in Reports and the cash expected in the drawer (cash refunds); cash refunds are blocked while the day is closed.

## Start by itself on Windows (Step 11)
One time, on the cashier PC: right-click **install-autostart.bat** > *Run as administrator*. It (1) makes the POS start whenever the PC turns on, even before anyone logs in, (2) opens the Windows Firewall for port 3000 on the shop network, (3) stops the PC from sleeping/hibernating on mains power, then starts the server and checks it.
- If the server ever crashes or stops, it starts again by itself after 5 seconds (`start-pos.bat` loop).
- **check-pos.bat**: is it running? · **show-log.bat**: last lines of today's log · **stop-pos.bat**: stop it (also stops the automatic restart) · **uninstall-autostart.bat**: remove auto-start (data untouched).
- Logs: `logs/pos-YYYY-MM-DD.log` (14 days kept): crashes, print errors, backups.
- `GET /api/health` (no login) answers `{"ok":true}` when the server is up.
- Do not also double-click start-pos.bat while auto-start is running (it will say the port is already in use). Use stop-pos.bat first.
- If you use a different port (`PORT=...`), also change `localport=3000` in install-autostart.bat.
- Linux: see `pizza-pos.service` (systemd) or use `pm2`.

## Delivery (Step 12)
Cashier screen > **Delivery** (waiter, cashier, manager).
1. Manager adds riders there (**+ Add rider**).
2. A delivery order appears under **Waiting for rider**. Choose the rider from the list (assign). **Out for delivery** works only after the kitchen marked the order ready; it then counts as served and leaves the kitchen screen.
3. Rider back: **Delivered**, or **Not delivered** (reason required; the order returns to Waiting, you can send it with another rider).
4. Cash on delivery: the rider card shows **Holds Rs ...**. Cashier presses **Receive cash**, ticks the orders being paid, enters the cash handed over. The orders are paid in cash and completed. A short/extra difference is written in today's list, the activity log and Reports (Delivery by rider). The cash drawer simply receives what was really counted, so closing the day stays correct.
- A delivery order cannot be edited or cancelled while out; use *Not delivered* first. Prepaid orders (paid at the counter) never count as rider cash.
- Receiving rider cash is blocked while the day's cash drawer is closed.
- API: `GET/POST /api/riders`, `PUT /api/riders/:id`, `GET /api/delivery/orders`, `PATCH /api/orders/:id/delivery` (`assign|unassign|out|delivered|failed`), `POST /api/riders/:id/settle`, `GET /api/delivery/settlements`.

## Urdu / Roman Urdu (Step 13)
- **Urdu item names:** Menu > edit item > "Urdu name for the kitchen". The kitchen screen shows it in large Urdu letters under the English name, and it is copied into each order. Notes can be typed in Urdu or Roman Urdu (any phone keyboard) and show correctly in the kitchen.
- **Quick notes:** on the order screen press the pencil next to a line's note box, then tap a ready-made note ("No onion", "Piyaz nahi"...). Managers edit the list in Printers > Quick notes (one per line, Urdu allowed).
- **Urdu on paper:** thermal printers cannot print Urdu letters as text, so there is a second mode. Printers > **Slip style > Pictures**. The cashier/waiter screen then draws the kitchen slip, ORDER CHANGED slip and bill as a picture and sends it to the printer. Urdu names, Urdu notes and an Urdu bill footer (for example "شکریہ") print correctly. **Test kitchen / Test bill** print an Urdu sample.
- In Pictures mode the screen that took the order sends the slip (the server no longer prints by itself), so keep that screen open until it prints. "Printer's own letters" mode (default) is unchanged: faster, English only.
- Paper width 58 mm = 384 dots, 80 mm = 576 dots (taken from the paper width setting).

## Tables (Step 14)
Cashier screen > **Tables** (waiter, cashier, manager).
- **Set up:** manager presses *Manage tables* and adds many at once (for example 1 to 12, optional prefix and seats) or one by one ("Roof 1"). Once tables exist, a dine-in order must use one of them (the order screen shows a table list, busy ones marked). With no tables the old free-typed table number keeps working. Tables used by old orders that are not in the list appear under "In use, but not in the table list".
- **Map colours:** green = free, orange = kitchen working, red = waiting to pay (everything served, money still due). A table is free again when its orders are paid (completed) or cancelled.
- Tap a table: see its orders, **New order here**, **Add / change items** (opens the order for editing), **Take payment** (cashier), **Move table**, **Join tables**.
- **Move table** (waiter/cashier): all open orders go to a free table. The kitchen gets the "TABLE: 1 -> 2" change (beep, and a change slip if printing is on).
- **Join tables** (cashier/manager): the open orders of both tables become ONE order (the oldest one at the target table) with one bill. Payments already taken move with it; the other orders show as cancelled "merged" and are not counted as cancelled sales. The kitchen sees "JOINED" and NEW marks, and the order goes back to the least finished status so nothing is missed.
- A table cannot be renamed or removed while it has open orders. API: `GET /api/tables`, `POST /api/tables`, `POST /api/tables/bulk`, `PUT /api/tables/:id`, `POST /api/tables/transfer`, `POST /api/tables/merge`.

## Stock / ingredients (Step 15)
Cashier screen > **Stock** (cashier + manager; red number = how many ingredients are low or finished).
- **Manager** adds ingredients (name, unit, starting stock, alert level) and writes **recipes**: for each menu item and size, how much of each ingredient one piece uses (e.g. Fajita Large = 300 g aata + 200 g cheese; "same recipe for all sizes" button). Items without a recipe never change stock.
- **Automatic:** when an order is placed the recipe amounts are taken off. Editing an order only takes / gives back the difference. Cancelling an order that the kitchen has not started gives the stock back; after cooking started it does not (food is gone). Joining tables keeps stock correct. Each order remembers exactly what it took, so changing a recipe later never distorts old orders. Orders made before this step are never touched.
- **Cashier / manager:** *Received* (bought stock), *Wasted* (reason required). **Manager only:** *Count* (type what is really on the shelf, the difference is recorded), *Edit*, recipes.
- **Alerts:** "Kam" (at or below the alert level) and "Khatam" (zero or less). Menu items whose ingredient is not enough for one piece show "Stock khatam" on the order screen (by default only a warning: selling is not blocked, stock may go below zero; see the next point).
- **Stop selling when an ingredient runs out (Step 22):** Staff > Rules > *When an ingredient runs out* > "Stop selling". Then an order (or an order edit that adds items) that the stock cannot cover is refused with a message such as "Cheese (needs 600 g, only 500 g left)"; nothing is saved and stock stays as it was. Items (or just one size) whose ingredients cannot cover even one piece are greyed out as **Sold out** on the order screen; they come back by themselves when stock is received or counted. Only items with a recipe are affected; hidden ingredients are ignored. If the stock count is wrong, a **manager** gets "Sell anyway?" and can go ahead (written in the Activity log as *Sold although stock short*); waiters and cashiers cannot. Default is "Only warn", the old behaviour.
- **History** tab: every sale, cancel-give-back, receipt, waste and count with who and when.
- API: `GET /api/stock`, `GET /api/stock/alerts`, `POST /api/stock`, `PUT /api/stock/:id`, `POST /api/stock/:id/move` (`{kind: purchase|waste|count, qty, note}`), `GET /api/stock/moves?ingredient=`, `GET /api/stock/recipes`, `PUT /api/stock/recipes/:itemId` (`{size, lines:[{ingredient_id, qty}]}`). Rule: `GET/PUT /api/admin/settings` field `soldOutMode` (`warn`|`block`); in block mode `POST /api/orders` and `PUT /api/orders/:id` answer 409 `{error, code:"stock"}` when stock is short, and a manager can repeat the call with `override_stock:true`. `GET /api/stock/alerts` also returns `mode` and `outLines` (`[{name,size}]`). WebSocket: `stock_changed`.

## Delivery charge (Step 17)
Staff > Rules > **Delivery charge** (manager): an amount in Rs added to every delivery order (0 = none). It is added after the discount (it is never discounted). The order screen shows a *Delivery charge* box for delivery orders with the shop amount filled in: the **cashier / manager** can change or waive (0) it for one order, also when editing the order; the **waiter** cannot. Each order keeps its own charge, so changing the shop amount later does not touch old orders. The charge is on the bill/slips, counts in the rider's cash and in sales, and Reports shows "Delivery charges" separately. The kitchen is not shown charge changes (they go to the Activity log).

## Changing the order type (Step 18)
Edit an order (Today's orders > Edit) and tap **Dine-in / Takeaway / Delivery**; then *Save changes*. Cashier / manager only (waiters cannot). Delivery needs phone and address; dine-in needs a table (from the list if tables are set up); leaving dine-in clears the table; leaving delivery removes the delivery charge and forgets the rider; entering delivery adds the charge (cashier can change/waive it). The kitchen gets "TYPE: takeaway -> delivery" as a change (beep + slip). Not possible when the order is out for delivery / delivered / completed / cancelled, or when the new total would be less than what the customer already paid (a manager must refund first). API: `PUT /api/orders/:id` with `type`.

## Cashier refund with manager approval (Step 19)
A **cashier** can now press *Refund / cancel* on an order, but the refund only goes through when a **manager types his PIN** in the refund box (any manager's PIN works; the cashier stays logged in). Managers refund without a PIN. Waiters cannot refund. A wrong PIN is refused (5 wrong tries lock approvals for 1 minute) and written to the Activity log; an approved refund is logged as "[approved by NAME]" next to the cashier's name. API: `POST /api/orders/:id/refund` with `manager_pin`.

## Split the bill between people (Step 20)
Take payment > **Split the bill between people** (cashier / manager). Choose **Equally** (2 to 12 people) or **By items** (each person picks which items are theirs; the discount is shared by item value and the delivery charge equally). Press *Work out the shares*, then **Pay** next to each person: the amount is filled in, the method can differ per person (cash / card / Easypaisa / bank), and change for cash is worked out against that person's share. The order is completed when the last person has paid. The plan is saved on the order, so the dialog can be closed and reopened; editing the order items or joining tables clears the plan (split again, payments already taken stay under "Person N"). The bill/receipt lists each person with the method and amount. A split is not possible after a normal part payment, after a refund, or on a cancelled order. API: `POST/GET/DELETE /api/orders/:id/split`, `POST /api/orders/:id/pay` with `payer`.

## Live updates
Connect a WebSocket to `ws://SERVER_IP:3000/ws?token=LOGIN_TOKEN`. Messages: `order_new`, `order_updated`, `order_edited`, `menu_changed`, `stock_changed`.

## API
GET/POST /api/menu · PUT/DELETE /api/menu/:id
POST /api/orders · GET /api/orders?status=new,preparing · GET /api/orders/:id
PATCH /api/orders/:id/status · POST /api/orders/:id/pay (`{amount, method}` or `{payments:[{amount, method}]}`) · GET /api/reports/daily · GET /api/reports/export?kind=orders|items|payments|reservations|cashmoves|customers|daily&from=&to= (CSV, manager)
PUT /api/orders/:id (edit items) · POST /api/orders/:id/ack (kitchen: seen) · POST /api/orders/:id/refund (manager) · POST /api/orders/:id/print (`{target:"kitchen"|"receipt"}`) · POST /api/print/image (picture slips) · GET/PUT /api/settings/quicknotes

## Android app and Bluetooth printers (Step 16a)
The server only prints to **network (LAN)** printers. For a **Bluetooth** printer use the Android app (separate project `pizza-pos-android`): it shows the same screens, and prints bills/kitchen slips from the phone to a Bluetooth printer paired with it. Nothing to change on the server, except this update adds `POST /api/print/log` (so reprints made over Bluetooth appear in Staff > Activity log).
Use one way per role: if a role (kitchen or bill) has a LAN printer IP here **and** a Bluetooth printer on a phone, slips can come out twice.

## Online backup (Step 16b)
A copy of every daily backup can also be kept **online**, so it survives a stolen, burnt or dead PC. Open **Backup > Online copy (cloud backup)** on the cashier screen (manager only), or `http://SERVER_IP:3000/cloud.html`.
- Works with any S3-compatible storage. Free choice: **Backblaze B2** (10 GB free, no credit card). Cloudflare R2, Amazon S3, Wasabi and MinIO also work. The page explains how to get the bucket, endpoint and key (the screen has a short guide).
- After each local backup the file is compressed (gzip) and uploaded. **No internet? Nothing breaks**: the upload waits and is retried every 10 minutes, and again when the server starts.
- Optional **passphrase**: copies are locked (AES-256) before they leave the PC. Without the passphrase nobody can open them, so write it down.
- Old online copies are deleted after the chosen number of days (default 60). Only files named `pizza-DATE_TIME.db.gz` in your folder are ever deleted.
- **Test connection** writes and removes a small test file; clear messages for wrong key, wrong region, wrong bucket, wrong PC clock and no internet.
- On a Backblaze bucket choose **Lifecycle: keep only the last version**, otherwise deleted copies still use space.
- Settings are saved in `cloud.json` (contains the key, like `printers.json`; do not share it). Progress is in `cloud-state.json`.
**Restore from an online copy**
1. Same PC: Online copy page > **Show the copies** > **Copy to this PC**, then restore as described under "Daily backup".
2. New PC: download the `.db.gz` (or `.db.gz.enc`) file from your storage website, put it in the server folder and run `node ungz.js pizza-2026-10-04_0400-auto.db.gz` (add the passphrase as a second word for `.enc` files). Then copy the resulting `.db` over `pizza.db` with the server stopped.

## Android app extras (Step 16c)
- **"Order ready" alerts:** when the kitchen marks an order ready, the waiter's phone (Android app) plays a sound and vibrates, even if the app is closed. Served by `GET /api/events` (the phone asks and the server answers as soon as there is news). Nothing to configure on the server.
- **New order and delivery alerts (Step 23):** the same `GET /api/events` also carries `order_new`, `delivery_failed` and `delivery_delivered` for the cashier/manager phones. Nothing to configure.
- **Server finds itself:** the server also listens on **UDP port 47310** so the app can find it by itself (no IP typing; useful when the router gives the PC a new IP). Allow Node.js on Private networks in Windows Firewall (the first-start question covers TCP and UDP). Set `NO_DISCOVERY=1` to switch it off, `DISCOVERY_PORT=` to change the port.
- The phone's quiet background check does not renew the login (`quiet=1`), so a phone left logged in still logs out after 12 hours of no real use.


## Table reservations (Step 24)

`/reservations.html` (waiter, cashier, manager): new booking (name, phone, people, date, time, optional table, note), list per day, **Seat** (opens the cashier on that table), **No-show**, **Cancel**, **Restore**. A booking holds its table for 90 minutes; an overlapping booking of the same table is refused. The tables screen marks a table that has a booking today ("Booked 7:30pm") and turns it purple when the booking is within the hour. A booking never blocks a walk-in. API: `GET/POST /api/reservations`, `PUT /api/reservations/:id`, `POST /api/reservations/:id/status`. Nothing to configure; the `reservations` table is created automatically (existing databases upgrade by themselves).

## Booking report and no-shows (Step 25)

Reports (manager) now has a **Table bookings** block for the chosen period: bookings and guests, seated, **no-shows** (with the no-show rate among bookings whose result is known), cancelled, still waiting, and **past bookings nobody marked** (Seat or No-show them). Guests who missed more than once in the period are listed (matched by phone, else by name). **Download for Excel > Bookings** gives one line per booking. API: `reservations` added to `GET /api/reports/summary`; `kind=reservations` on `GET /api/reports/export`. Nothing to configure.

## Weekly repeat bookings (Step 26)

New booking > **Repeat**: *Every week* for 4, 8 or 12 weeks makes the same booking (same weekday, time, table) for each coming week. The first date must be free (otherwise refused as before); a later week whose table is already taken is **skipped** and the screen lists the skipped dates. Repeated bookings show a **Weekly** badge; **Cancel this and later** cancels this booking and every later one still waiting in the series (seated ones are never touched). Editing or cancelling one booking changes only that one. API: `repeat_weeks` (1 to 12) on `POST /api/reservations`, and `POST /api/reservations/:id/cancel-series`. Existing databases get one new column (`series_id`) automatically.

## Delivery areas with their own charge (Step 27)

Staff > Rules > **Delivery areas** (manager): one per line, like `Model Town = 150`. When an order is for delivery the cashier or waiter picks the **Delivery area** and that area's charge is used instead of the standard one (the cashier or manager can still change the amount on one order; a waiter can only use the area's charge). Cashier/manager can move an order to another area in Edit (the charge follows; waiters cannot). Leaving the area empty keeps the standard charge, so nothing changes if you do not set up areas. An area removed from the list later stays on the old orders that have it. Reports show **Delivery by area**; the Orders CSV has a new last column **Delivery area**. API: `deliveryZones` in `/api/admin/settings` (also in `/api/auth/me` settings), `delivery_zone` on `POST /api/orders` and `PUT /api/orders/:id`. Existing databases get one new column (`orders.delivery_zone`) automatically.

## Step 28 (Android app 1.2)

The Android app now opens **Today's orders** when a "New order" / "Order ready" alert is tapped; for that the cashier screen accepts `/cashier.html?tab=orders` (nothing else changes on the server). The rest of Step 28 is in the Android app's README (alerts start again after a phone restart).


## Delivery area on slips and screens (Step 29)
If a delivery order has a delivery area (Staff > Rules > Delivery areas), it now shows on the kitchen slip (`AREA: Model Town`, bold, above phone/address; also in Pictures/Bluetooth mode), on the kitchen screen card (`Delivery · Model Town`) and on the delivery board card. Orders with the standard charge (no area) look as before. No database or API change.

## Cash in/out in Reports (Step 30)
Reports (manager) now has **Cash in / out of the drawer** for the chosen dates: total cash out and cash in, then each reason with how many times and the amount ("Gas cylinder" and "gas cylinder " count as one reason), and per-day out/in when the range is more than one day. It only appears if there were cash moves. **Download for Excel > Cash in/out** gives one line per move (cash out is negative). API: `/api/reports/summary` has a new `cashMoves` field (null when none), and `/api/reports/export?kind=cashmoves`. No database change.

## Ingredient cost and food cost (Step 31)
Stock > New ingredient / Edit (manager): optional **Cost of one unit in Rs** (for example cheese 900 per kg). The ingredient card then shows `Rs 900/kg · worth Rs 9,000` (shelf value). Cashiers never see costs. **Reports > Ingredient cost (estimate)**: ingredients used by the orders of the chosen dates (cancelled orders not counted) x the cost per unit **as it is today**, the food cost % of food sales (delivery charges left out), the 8 most expensive ingredients, and how many used ingredients have no cost yet. It only appears once at least one ingredient has a cost. It is an estimate: it needs recipes, and changing a cost changes past reports too (the old price is not remembered). Old databases get a `cost` column automatically (0 = not entered).

## Cost remembered at sale time (Step 33)
Each order now remembers what its ingredients cost when the order was taken (`order_usage.cost`). Changing an ingredient's cost later no longer changes old **Ingredient cost** figures; only new orders use the new cost. Edits: quantity that stays keeps its old price, quantity added is priced at that moment's cost, quantity removed goes at the old price. Orders from a time when no cost was entered use today's cost (as before). On the first start after the update, existing orders are fixed at today's cost once (ingredients with no cost stay open). Step 34: **Profit by item** now works the same way: each order line remembers the ingredient cost of one piece (`order_items.cost_each`, set when the line is added; older lines are fixed once at today's recipes and costs on first start). Lines without it use today's recipe. No API change.

## Price of ingredients received (Step 36)
Stock > **Received**: optional **Paid in total (Rs)** for the whole quantity (cashier or manager). A manager can tick **Also set the cost of one unit from this price** (paid / quantity); orders already taken keep their old cost (Step 33). History shows the price to managers only. **Reports > Ingredients bought** (manager): total paid, deliveries without a price, biggest ingredients. This is not added into the bottom line (that uses ingredients *used*). API: `POST /api/stock/:id/move` accepts `paid` and `update_cost` (purchase only); `/api/reports/summary` has `purchases`. New column `stock_moves.paid`.

## Late count on the Today's orders tab (Step 71)
The **Today's orders** tab on the cashier screen shows a red **· N late** next to the open-order number whenever some orders are late (kitchen 30+ minutes, Ready 20+ minutes, the same rule as the red "!" and the **Late** filter). It is visible while the **New order** tab is open, so the cashier notices without switching tabs, and it disappears when nothing is late. It refreshes with the list (live updates and every minute). A waiter under "own orders" only counts their own orders. Only `public/cashier.html` changed; nothing is stored.

## Late filter in Today's orders (Step 70)
A fifth filter button, **Late**, shows only the orders that have the red "!" from Step 69: kitchen orders 30 minutes or more old and Ready orders not served for 20 minutes or more. It has its own count and works with the search box like the other buttons. The list and count refresh every minute, so an order moves into Late by itself. Screen change only: no new API, no database change.

## How long an order has been waiting (Step 69)
In **Today's orders** every open order (new, preparing or ready) shows next to its status how long it has been waiting: for orders in the kitchen the time since they were placed, for Ready orders the time since they became ready (for example "12 min", "ready 4 min", "1 h 5 min"). It turns red with "!" when a kitchen order is 30 minutes or more old, or a Ready order has not been served for 20 minutes or more (the same limits as Orders waiting in Shop check). Served, completed and cancelled orders show nothing. The numbers refresh every minute while the page is open. The time comes from the server's PC clock when the order was made, so keep the PC date and time correct. Screen change only: no new API, no database change.

## Counts on the filter buttons (Step 68)
Each filter button in **Today's orders** now shows a small number: how many orders are in that list (for example **Not paid 3**, **In kitchen 2**, **Ready 1**). A button with no orders shows no number. The numbers do not change when you type in the search box (only the list below gets shorter), and they follow the same rule as the list, so a waiter under the "own orders" rule sees counts of their own orders only. Screen change only: no new API, no database change.

## Filter buttons in Today's orders (Step 67)
Under the search box of the cashier screen's **Today's orders** tab there are four buttons: **All**, **Not paid** (not cancelled, paid less than the total), **In kitchen** (new or preparing) and **Ready** (ready, not yet served). They work together with the search box (for example Not paid + a phone number). The filter goes back to All when the page is reloaded. It only filters the list already on screen (so a waiter under the "own orders" rule still sees only their own), so there is no new API and no database change.

## Not paid yet in Excel (Step 66)
**Reports > Download for Excel > Not paid yet** gives one line for every order of the chosen dates that is not cancelled and has been paid less than its total: Date, Order no, Time, Type, Table, Customer, Phone, Status, Total, Paid, Still owed, Taken by, Rider. Unlike the list on the Reports screen it has all the orders, not only the first 30. Fully paid and cancelled orders are not in it. API: `/api/reports/export?kind=unpaid&from=..&to=..`. No database change.

## Orders not paid yet (Step 65)
**Reports > Not paid yet (orders)** (manager) lists the orders behind the **Not paid yet** card: every order of the chosen dates that is not cancelled and has been paid less than its total, oldest first, with order no, date, type, table, customer, phone, total and still owed (first 30; the rest are counted as "...and N more"). The part is not shown when everything is paid. Cancelled orders are not listed. API: `/api/reports/summary` has a new `unpaidOrders` field. No database change.

## Discounts, cancels, refunds in Excel (Step 64)
**Reports > Download for Excel > Discounts, cancels, refunds** gives one file with one line for every discount, cancelled order, refund and failed delivery of the chosen dates: Date, Time, **Kind** (Discount / Cancelled order / Refund / Failed delivery), Order no, Amount, Reason, Staff, Rider. Use Excel's filter on Kind to look at one sort. Cancelled orders merged into a table order are not listed; cancelled orders do not appear as discounts. Reasons are shown as written (no joining of "Staff" and "staff "). Amounts are all positive. API: `/api/reports/export?kind=exceptions&from=..&to=..`. No database change.

## Refunds by reason (Step 63)
**Reports > Refunds by reason** (manager) shows, for the chosen dates, how many refunds were given and the total handed back, a list by reason (capital letters and extra spaces do not matter: "Cold pizza" and "cold  pizza " are one reason; most money first) and a list **By staff** (who handed the money back, with the count and amount). Every refund counts, including the refund part of "Refund + cancel" and refunds of orders cancelled later (the money really went back). The part is not shown when there was no refund. The reason was already compulsory, so nothing new is asked at the counter. API: `/api/reports/summary` has a new `refundReasons` field. No database change.

## Deliveries that failed (Step 62)
Each time a rider's order is marked **Not delivered**, the server now keeps a record (date, rider, the reason written, order value). **Reports > Deliveries that failed** (manager) shows, for the chosen dates, how many failed and their value, a list by reason (capital letters and extra spaces do not matter) and a list by rider. An order that fails twice counts twice; a failed order that is cancelled later is still counted. The part is not shown when nothing failed. Failures from before this step were not recorded and do not appear. API: `/api/reports/summary` has a new `failedDeliveries` field. New table `delivery_failures`.

## Cancel reason (Step 61)
When the cashier presses **Cancel** on an order, the screen asks **Why?** (optional, up to 60 characters; OK cancels, Cancel keeps the order). A manager's **Refund + cancel** uses the refund reason as the cancel reason. **Reports > Cancelled orders by reason** (manager) lists, for the chosen dates, how many orders were cancelled for each reason and their value, most first; capital letters and extra spaces do not matter (\"Customer left\" and \"customer  left \" are one reason), orders with no reason show as \"(no reason written)\", and orders merged into another table order are not counted. The Activity log shows the reason: `order.status #12 new -> cancelled (Customer left)`. API: `PATCH /api/orders/:id/status` accepts `reason` (only used when cancelling); `/api/reports/summary` has a new `cancelReasons` field. New column `orders.cancel_reason`.

## Discount reason (Step 60)
Under **Discount** on the cashier screen there is an optional **Reason** (up to 60 characters, for example `Staff` or `Regular customer`); cashier and manager can fill it, waiters cannot give discounts so they do not see it. It is kept on the order (`discount_reason`), shown again when the order is edited, written in the Activity log with the discount, and removed if the discount is set to 0. **Reports > Discounts by reason** adds up the discounts of the chosen dates by reason (capital letters and extra spaces do not matter; cancelled orders are not counted; discounts with no reason are listed as *(no reason written)*). The reason is not required. It is also not in the CSV downloads yet.

## Search in Today's orders (Step 59)
The **Today's orders** tab on the cashier screen has a search box. It matches the order number exactly (`12` or `#12`; `1` does not show 12), the customer's name, the phone number (3 or more digits; `0300-1234567`, `03001234567` and `+92 300 1234567` all find the same order), the table, the rider, the address, or any item name in the order. It only filters the list already on screen (today's orders, and for a waiter under the "own orders" rule only their own), so there is no new API.

## Day summary on WhatsApp (Step 58)
After the day is closed, **Cash drawer** shows **Send day summary on WhatsApp**. It opens WhatsApp with a ready message (shop name, date, and the cash result; the manager's message also has sales, orders, average order, how the money was received, discounts, refunds, cancelled orders and unpaid amount). No phone number is stored: WhatsApp asks whom to send it to. The cashier's message has only the cash lines, because sales figures are for the manager. The sales figures are worked out again when the screen opens, so they match Reports. `GET /api/cash/today` has them in `summary` (manager only, closed day only).

## Days of the week (Step 57)
**Reports > Days of the week** (manager), only when the chosen period is **14 days or more**: for each day of the week, the average orders and average sales per day, counting only dates that had orders (the number of such days is shown), with the best day marked. Cancelled orders are not counted. `GET /api/reports/summary` has it in `weekdays`.

## Slow sellers (Step 56)
**Reports > Slow sellers** (manager), only when the chosen period is **7 days or more** (for a single day almost everything "did not sell"): the 5 active menu items sold least (pieces and amount) and the active menu items **not sold at all** (with category; the first 40 are listed). Items are matched by name, cancelled orders are ignored, and hidden items are not listed. A newly added item shows as "not sold" until it sells. `GET /api/reports/summary` has it in `slowItems`.

## Compare with the period before (Step 55)
**Reports** now shows under **Sales**, **Orders** and **Average order** a small line such as `+12% vs 29 Sept to 1 Oct 2026`: the same number of days that end the day before the chosen period (one day chosen = the day before; 7 days = the 7 days before). Green is up, red is down. Nothing is shown when the earlier period had no orders. Cancelled orders are not counted. `GET /api/reports/summary` has the numbers in `previous` (`from`, `to`, `days`, `orders`, `sales`, `avgOrder`). Only these three figures are compared.

## Orders waiting (Step 54)
**Shop check** (manager) has an **Orders waiting** line for today's open orders: not started or being made for more than 30 minutes, Ready for more than 20 minutes and not served (or, for delivery, not sent out), or out for delivery for more than 90 minutes. Any of these gives *Check*; more than 60 minutes (any of the three) gives *Problem*. It lists up to 5 orders, worst first. Cancelled, completed, delivered and served (not out) orders are not counted. It only looks; nothing is changed. The limits are fixed. Press *Check again* to refresh.

## Kitchen speed (Step 53)
The server now remembers the time an order was **first** marked Ready (`ready_at`; marking Ready again after an edit does not change it). **Reports > Kitchen speed** (manager) shows, for the chosen dates, the average minutes from order placed to Ready, how many took more than 20 minutes, a line per order type and the 5 slowest orders. Orders made before this update have no time and are skipped; cancelled orders are not counted. The section is hidden when there is nothing to show. The 20 minute limit is fixed. Together with Delivery speed (Step 52) it shows whether a late delivery was slow in the kitchen or on the road.

## Delivery speed (Step 52)
**Reports > Delivery speed** (manager) for the chosen dates, from delivered orders that have both times: average minutes the order waited before the rider left, average minutes on the road, average order-to-door, how many took more than 45 minutes, a line per rider (deliveries, average, how many over 45 min) and the 5 slowest orders. Orders delivered before the times were recorded, takeaway/dine-in and cancelled orders are not counted. The section is hidden when there is nothing to show. No new setting; the 45 minute limit is fixed.

## Reservations: WhatsApp reminder (Step 51)

On the **Reservations** screen every booking that is still *Booked* and has a phone number (7 or more digits) has a **WhatsApp** button. It opens a WhatsApp chat with that guest and a ready message, for example: "Assalam o Alaikum Ali Khan, this is a reminder of your table booking at Roma Pizza: 4 people on Tue, 6 Oct at 7:30 pm. Please reply to confirm. Thank you!" (shop name from Printers settings; the message can be edited before sending). Numbers without a country code are treated as Pakistan (+92), same as the Customers screen. Nothing is sent by the POS, the cashier or waiter presses Send in WhatsApp. Seated, cancelled and no-show bookings have no button. Only `public/reservations.html` changed.

## Shop check (Step 50)

Manager only: open `/check.html` (link on the server's home page, `http://SERVER:3000/`). It looks at the things the pre-trial checklist asks about and marks each **OK**, **Check** (worth a look) or **Problem**: the PC clock compared with the device you are using (more than 15 minutes apart is a Problem), menu (only demo items / demo items still active), staff (no cashier login), LAN printers (opens a connection to the IP and port for a moment; no paper comes out), the last daily backup (older than 36 hours), the USB / second copy folder, the online backup (off, half filled in, last upload failed), whether today's cash drawer is opened, and a database health check. **Check again** repeats it. It changes nothing. A Bluetooth printer is paired on the phone, so the server cannot see it (use Test print in the Android app). API: `GET /api/check?now=ISO_TIME` (manager). Files: `check.js`, `public/check.html`.

## Customers: New order button (Step 49)

Every customer card on the **Customers** screen has a **New order** button. It opens the cashier screen with **Delivery** already chosen and the customer's phone and name filled in; a moment later the usual lookup adds the earlier address, delivery area, the customer note and the **Same as last time** button. Change the type pill (Takeaway) if the customer wants to collect. Link format: `/cashier.html?newfor=PHONE&name=NAME` (only digits and `+ - ( ) .` are accepted in the phone; it does nothing while another order is being edited). Only `customers.html` and `cashier.html` changed.

## Customers: download the list (Step 48)

On the **Customers** screen, **Download list (Excel)** saves exactly what the search box, Sort and Filter are showing, but **all** matches, not only the first 50 (up to 5000), as `customers-YYYY-MM-DD.csv` with columns Name, Phone, Orders, Spent, Last order, Note. For example "Not seen 30+ days" + "Biggest spender" gives a list of lapsed good customers to call or message. Cashier or manager; each download is written to the activity log. API: `GET /api/customers/export?q=&sort=&lapsed=`. Names and notes starting with `=`, `@`, `+` or `-` are made safe for Excel, same as the Reports downloads.

## Customers: WhatsApp button (Step 47)

Every customer card on the **Customers** screen has a **WhatsApp** button that opens a chat with that number in WhatsApp (phone app or WhatsApp Web). Numbers without a country code are treated as Pakistan (+92): `0300-1234567` and `3001234567` both open `+92 300 1234567`; a number written with `+` or `00` and another country code is used as written. Nothing is sent by the POS, the cashier writes the message. Handy together with **Not seen 30+ days**. Only changes `public/customers.html`.

## Customers: sort and "not seen for a while" (Step 46)

On the **Customers** screen two drop-downs sit under the search box. **Sort**: Newest order first (as before), Most orders, or Biggest spender. **Filter**: All customers, or Not seen 30+ / 60+ / 90+ days (last order more than that many days before today's business date). Search, sort and filter work together, for example "Not seen 30+ days" + "Biggest spender" shows your best customers who stopped coming. Numbers with only a note never show up as "not seen". API: `GET /api/customers?q=&sort=recent|orders|spent&lapsed=30` (cashier/manager). It only reads; nothing is written.

## Customers: recent orders and note in the CSV (Step 45)
Each customer card on the Customers screen that has orders now has **Recent orders**: the last 5 orders of that phone number (order number, date, type, total and a short items text such as `2 x Fajita (Large), 1 x Coke`; cancelled orders are not shown). `GET /api/customers/orders?phone=` (cashier or manager) returns `{ orders: [{ id, order_no, date, type, total, items }] }`. The **Customers** CSV (Reports > Download for Excel) has a new last column **Note** with the standing customer note (empty when there is none).

## Customers screen (Step 44)
**Customers** (link in the cashier header, cashier and manager only, `/customers.html`) lists every phone number that has an order (cancelled orders and orders without a phone number do not count) or a saved note, newest order first. Search by name, part of the phone number (3 or more digits, any way of writing it, `+92 300 1234567` works) or text in the note. Each card shows orders, total spent, last order date and the note, with **Add note / Edit note** (the same 200-letter note as Step 42, also for a number that has not ordered yet). At most 50 customers are shown (`Showing 50 of N`); search to narrow down. API: `GET /api/customers?q=` returns `{ total, customers: [{ name, phone, orders, spent, avg, last, note }] }`. Read-only; notes are saved with `PUT /api/customers/note`.

## Customer note on delivery slips (Step 43)
For **delivery** orders the customer's note (Step 42) is also printed on the kitchen slip under the address as **CUSTOMER: ...** (text slips, picture slips and Bluetooth) and shown as a yellow box on the Delivery board card, so the rider sees things like a gate code. It is looked up by phone number every time (not copied into the order), so changing or removing the note updates open orders too and a reprint shows the new text. Takeaway and dine-in slips and the customer's bill never show it. The order JSON has `customer_note` (empty for non-delivery orders).

## Customer note (Step 42)
On the order screen (takeaway or delivery) a yellow box under the customer fields shows a standing note for the phone number typed (7 or more digits), for example "gate code 4411" or "no onion ever". The cashier or manager taps **Add note / Edit** and types up to 200 characters; an empty note removes it. The note belongs to the phone number (last 10 digits, so `0300-1234567`, `03001234567` and `+92 300 1234567` share it), not to one order, and it can be saved for a number that has no order yet. Waiters can read it but not change it (under the "own orders" rule a waiter only sees notes of their own customers). It is shown on screen only, not printed. API: `PUT /api/customers/note` `{phone, note}`, and `note` is returned by `GET /api/customers/lookup`. Stored in the `customer_notes` table of `pizza.db`, so the normal backup covers it.

## Same as last time (Step 41)
After the phone number of a regular customer is typed (takeaway or delivery), a **Same as last time (N items)** button appears under the customer fields. It puts the items, quantities and notes of the customer's last order (cancelled orders are ignored) into the cart at **today's menu prices**. Items that are no longer on the menu, or sizes that are sold out under the *Stop selling* rule (managers can still sell them), are skipped and counted in the message. The button goes away after use, when the phone number changes, on Clear, and while editing an order. A waiter under *Only the orders they took themselves* only gets items from their own orders. `GET /api/customers/lookup` now also returns `usual` (up to 30 lines) and `usualOrder`.

## Best customers (Step 40)
**Reports > Best customers** (manager) for the chosen dates: how many customers ordered (one customer = one phone number, matched on the last 10 digits, so `0300-1234567`, `03001234567` and `+92 300 1234567` are the same person), how many **came back** (they had ordered before the period), how many are **new** and how many of those ordered again, and the top 10 by money spent (name, phone, orders, total). Cancelled orders are not counted. Orders with no phone number (mostly dine-in) are only counted in a note. The name shown is the one on the newest order. **Download for Excel > Customers** lists every customer in the period (not only the top 10). Nothing new is stored; it is worked out from the orders.

## Regular customers (Step 39)
On the order screen (takeaway or delivery, not while editing) type the phone number: after 7 digits the **name**, **address** and **delivery area** of the customer's earlier orders fill in by themselves (only boxes that are still empty) and a message says how many earlier orders there are. The number matches on its last 10 digits, so `0300-1234567`, `+92 300 1234567` and `03001234567` are the same customer. Cancelled orders are ignored; a waiter under the "own orders" rule (Step 38) only finds customers from their own orders. API: `GET /api/customers/lookup?phone=` (waiter, cashier, manager). No database change, no customer list is stored: it is read from the orders.

## Waiters see only their own orders (Step 38)
Staff > Rules > **What waiters can see**. With *Only the orders they took themselves* a waiter gets only the orders they took: order list, one order, Served, edit, "seen", print, the delivery board and live updates for other waiters' orders carry nothing (they get `{id}` only). Cashiers and managers see everything. Orders are matched by the staff name stored in `orders.created_by`, so renaming a waiter hides their old orders from them. The Tables map and table move still show which tables are busy. API: `waiterOwnOnly` (true/false) in `GET/PUT /api/admin/settings` (manager). No database change.

## Supplier on purchases (Step 37)
Stock > **Received** has **Bought from (optional)**: type a name (past names are suggested; capital letters and extra spaces do not matter). **Reports > Ingredients bought** adds a list by supplier (deliveries and total paid). No credit / amount-owed tracking. API: `POST /api/stock/:id/move` accepts `supplier` (purchase only); `GET /api/stock/suppliers`; `purchases.bySupplier` in `/api/reports/summary`. New column `stock_moves.supplier`.

## Rough bottom line (Step 35)
**Reports > Rough bottom line (estimate)** (manager): Sales minus ingredients used (Step 33 costs) minus cash taken out of the drawer (Cash drawer > cash out). Cash in is not counted as income. Cancelled orders are not counted. It is only a rough guide: rent, salaries and bills are missing unless paid from the drawer, and ingredients bought with drawer cash are counted twice. API: `/api/reports/summary` has a new `bottomLine` field (null until there is an ingredient cost or a cash out). No database change.

## Profit by item (Step 32)
Once ingredients have a cost (Step 31) and menu items have recipes, **Reports > Profit by item (estimate)** shows, for the chosen dates, each item's pieces sold, profit (sales minus ingredient cost of those pieces) and margin %, best profit first (a loss-making item shows in red), plus the total profit and margin on the costed items. Only item sizes that have a recipe can be costed; the card "No recipe" says how many sold sizes were left out. Cancelled orders are not counted; discounts and delivery charges are not spread over items. Uses today's recipes and costs. API: `/api/reports/summary` has a new `itemProfit` field (null until some ingredient has a cost). No database change.

## Running the server on an Android phone (Termux), no PC
1. Install **Termux** from F-Droid or its GitHub releases (the Play Store version is old).
2. In Termux: `pkg update`, then `pkg install nodejs unzip`. Check `node -v` shows 22.13 or newer (the server then uses Node's built-in SQLite, so `better-sqlite3` does not have to be built).
3. `termux-setup-storage` (allow), then copy the project zip from Downloads: `cp ~/storage/downloads/pizza-pos-full-step32b.zip ~ && unzip pizza-pos-full-step32b.zip && cd pizza-pos/pizza-pos-server`
4. `npm install --omit=optional` then `npm start`.
5. On the same phone open Chrome: `http://localhost:3000/cashier.html` (first time it asks for the owner name and PIN). Other phones on the same Wi-Fi or this phone's hotspot use the address the server prints.
6. Keep it alive: in Termux pull down the notification and tap **Acquire wakelock** (or run `termux-wake-lock`), set Termux battery to Unrestricted, and do not swipe it away.
Not available this way: Windows auto-start (.bat files). Data is in `pizza.db` inside that folder; back it up (Backup now, or copy the file).

## Phone backup copy on Shop check (Step 98)
When the server runs on a phone in Termux, **Shop check** (manager) has a new line, **Copy on this phone (Downloads)**. It looks in `Downloads/pizza-pos-backups` (Step 96) and shows how old the newest copied backup is. OK when it is under 36 hours old; **Check** when it is older, the folder is empty, or phone storage is not allowed yet (it says which command to run). On a PC the line does not show. Changed: `check.js` only. Restart the server once. No database change.

## Restore a backup on the phone (Step 97)
New file `restore-backup-termux.sh`. Stop the server first (`sh stop-termux.sh`). `sh restore-backup-termux.sh` only lists the backups (from `Downloads/pizza-pos-backups/` and `backups/`, newest first). `sh restore-backup-termux.sh latest` (or a list number, or a file name) replaces `pizza.db` with that backup after you type `YES`. An empty or damaged file is refused, and so is a running server. The current `pizza.db` is first saved as `backups/before-restore-<date>.db` (newest 5 kept), so a wrong choice can be undone. Then `sh start-termux.sh`. New file only, nothing else changed.

## One command to start on a phone (Step 94)
New file `start-termux.sh`. In Termux, inside the `pizza-pos-server` folder, run `sh start-termux.sh` instead of `npm start`. It switches on Termux's wakelock (the phone keeps the server awake) and starts the server again after 3 seconds if it ever stops or crashes. To quit press Ctrl + C. It does not touch the database. Still needed: Termux battery set to Unrestricted, and do not swipe Termux away from recent apps. New file only, nothing else changed.

## Server address on Shop check (Step 93)
Shop check (manager) has a new line, **Server address for other devices**, e.g. "Open http://192.168.100.9:3000 on the other phones/tablets (same Wi-Fi or hotspot)". It lists every Wi-Fi/hotspot address of the device the server runs on (a PC, or the phone in Termux), plus `http://localhost:3000` for the device itself. If the device has no Wi-Fi/hotspot address it shows "Check" with what to do. Changed: `check.js` and one line in `server.js`. Restart the server once. No database change.

## All screens fit a phone (Step 92)
Step 91's fix is now on every other screen that has the top bar: Menu, Reports, Tables, Bookings, Customers, Stock, Delivery, Cash, Staff, Shop check, Cloud backup and Kitchen. On a phone (narrower than 850 px) the links wrap onto several lines; wide screens look as before. Only the `.html` files in `public/` changed (one CSS rule each).

## Cashier screen fits a phone (Step 91)
On a phone (screen narrower than 850 px) the header links (Menu, Reports, Tables ... Backup) and the Late alert buttons now wrap onto several lines instead of sitting in one long row, so the page no longer comes out wider than the screen and pushed to the side. Wide screens (iPad landscape, PC) look as before. Only `public/cashier.html` changed.

## Customers who owe money (Step 90)
On the Customers screen each card shows a red **"Owes Rs ..."** line when that phone number has live (not cancelled) orders that are not fully paid. The second filter box has a new choice, **Owes money**, which lists only those customers. The Customers CSV download has a new last column **Owes**. Changed: `customers.js`, `server.js` (two lines), `public/customers.html`. No database change; restart the server once.

## Not paid list: oldest first (Step 89)
On Today's orders > **Not paid**, the orders are now listed oldest first (the one in the "oldest #N" note is on top), so the longest-waiting money is chased first. The other filters keep their usual order. Only `public/cashier.html` changed.

## Oldest unpaid order (Step 88)
The red "Still to collect" line (Not paid filter) now also says which listed order has been waiting longest, e.g. "Still to collect: Rs 4,500 from 3 orders · oldest #8, 3 h 20 min". It follows the search box and refreshes every minute with the list. Only `public/cashier.html` changed.

## Print the Not paid list (Step 87)
Next to the red "Still to collect" line (Today's orders > Not paid) there is a **Print list** button. It prints a simple page with the shop name, date/time, and one row per order (order no, customer name/phone or table, total, due) plus the total still to collect. It prints what the screen shows, so a search (say a rider or name) prints only those orders. Uses the normal browser print dialog (any printer, or Save as PDF). Only `public/cashier.html` changed.

## Reminder sent time (Step 86)
After you tap **Remind (WhatsApp)** on an order, the button on that device reads **"Remind again (sent 2:05 PM)"**, so you do not chase the same customer twice by mistake. It only shows that the WhatsApp link was opened, not that the message was actually sent. Remembered on this device only (other phones/tablets do not see it); old orders are forgotten automatically. Only `public/cashier.html` changed.

## WhatsApp payment reminder (Step 85)
In Today's orders, every order that still has money due and a customer phone number gets a **Remind (WhatsApp)** button. It opens WhatsApp with a ready message ("Assalam o Alaikum Ali, a gentle reminder: Rs 800 is still due for your order #12 at <shop name>. Please pay when you can. Thank you!"); you press send yourself. Numbers without a country code are taken as Pakistan (92). No button if the order has no phone, is cancelled or is fully paid. The shop name comes from Printers > Shop name. Nothing is sent or saved by the POS. Only `public/cashier.html` changed.

## Still to collect on the Not paid filter (Step 84)
On the cashier screen, Today's orders > **Not paid**, a red line above the list shows the total still owed, e.g. "Still to collect: Rs 4,500 from 3 orders". It counts only the orders listed, so typing in the search box (a name, a rider...) shows the amount for just those orders. Cancelled orders are not counted. Other filters show no line. Only `public/cashier.html` changed.

## Late alert Test button (Step 83)
With **Late alert: On**, a small **Test** button appears next to Snooze. Tap it to play a sample alert: the two beeps, the phone vibration (Android) and a red message "TEST: Late: #12 kitchen 35m | Still late: #15 ready 22m". Use it to check the volume or that the phone is not on silent before a rush. It works even while a snooze is running, and it changes nothing (no order, no setting, nothing saved). Only `public/cashier.html` changed.

## When does an order count as late? (Step 82)
With **Late alert: On**, a box in the header sets this for the device: **Late: 20/15m** (strict), **30/20m** (normal, same as Shop check, default) or **45/30m** (relaxed): the first number is minutes in the kitchen, the second minutes Ready and not picked up. It changes the red "!", the **Late** filter, the "N late" count, the tab title and the beeps on this device only. The choice is remembered on the device (also while Late alert is Off). Shop check on the server keeps 30/20. After changing it, the next look is silent (no sudden beeps for orders that just became late). Only `public/cashier.html` changed.

## Snooze length 15 / 30 / 60 minutes (Step 81)
With **Late alert: On** and no snooze running, a small box next to the Snooze button lets you pick **15 min, 30 min or 60 min** (the button then reads "Snooze 15m" etc.). The choice is remembered on the device. While a snooze runs the box is hidden and the button shows the minutes left. Only `public/cashier.html` changed.

## Snooze survives page reload (Step 80)
The snooze end time is now kept on the device (like the Late alert On/Off choice), so reloading or reopening the cashier page during the 30 minutes does not bring the beeps back. Only `public/cashier.html` changed.

## Late alert Snooze (Step 79)
With **Late alert: On**, a **Snooze 30m** button appears next to it. Tap it in a rush: beep, vibration and the red message stay silent for 30 minutes (late orders still show in red, and the tab title/count keep working). Button then reads "Snoozed 28m (tap to end)"; tap again to end early. After the snooze, orders that are still late and were last announced 10+ minutes ago give a "Still late" reminder. Turning Late alert Off also ends it. Only `public/cashier.html` changed.

## Late message says where and how long (Step 78)
The red late message now reads like "Late: #12 kitchen 35m, #15 ready 22m": "kitchen" = still being made, "ready" = made but not picked up. Only `public/cashier.html` changed.

## Late alert repeats every 10 minutes (Step 77)
With **Late alert: On**, an order that is still late 10 minutes after its last alert beeps again with "Still late: #12". It stops when the order is served, paid or cancelled. Only `public/cashier.html` changed.

## Late alert vibrates on phones (Step 76)
With **Late alert: On**, Android phones also vibrate when an order becomes late (same moment as the beep). iPhone browsers do not support vibration, so they only beep. Only `public/cashier.html` changed.

## Tap the late message (Step 75)
Tapping the red "Late: #12" message opens Today's orders with the Late filter selected. Only `public/cashier.html` changed.

## Late alert shows order numbers (Step 74)
With **Late alert: On**, the beep now comes with a red message such as "Late: #12, #15" (up to 4 numbers, then "+N more") for about 6 seconds. Only `public/cashier.html` changed.

## Late alert beep (Step 73)
Cashier screen header > **Late alert: Off / On**. On = two short beeps when an order becomes late (kitchen 30+ min, Ready 20+ min), once per order, remembered per device. Late count is also in the browser tab title (Step 72). Only `public/cashier.html` changed.

## Late count in the browser tab title (Step 72)
The number of late orders is also written in the browser tab title, e.g. **(2 late) Cashier**, so it shows when another tab or window is on top. A hidden tab refreshes only the count and title once a minute. Only `public/cashier.html` changed.

## Server on an Android phone (Termux)
`sh start-termux.sh` keeps the phone awake and restarts the server if it stops. Stop it with one Ctrl + C or `sh stop-termux.sh`. To start it by itself after a phone restart: install the Termux:Boot app, open it once, then run `sh install-termux-boot.sh` (undo with `sh install-termux-boot.sh remove`). Log: `logs/termux-boot.log`.

**Copy backups to the phone's Downloads (Step 96):** run `termux-setup-storage` once, then `sh copy-backup-termux.sh`. `start-termux.sh` also does it about every 6 hours. Copies go to `Downloads/pizza-pos-backups/` (newest 14 kept).

**Restore (Step 97):** `sh stop-termux.sh`, then `sh restore-backup-termux.sh` to see the list, then `sh restore-backup-termux.sh latest` (or a number or name), then `sh start-termux.sh`.


## Updating a shop to a new version (Step 254)
Never unzip a new version over the shop's folder by hand. Stop the POS (`stop-pos.bat` / `sh stop-termux.sh`), unzip the new version into a **different** folder, and from that new folder run:

- Windows: double-click `update-pos.bat` and type the shop's folder (e.g. `C:\pizza-pos\pizza-pos-server`)
- Termux / Linux: `node apply-update.js ~/pizza-pos-server`

It refuses if the server is still running. It first copies `pizza.db` to `backups/before-update-<time>.db` and the program files it replaces to `backups/program-before-update-<time>/`, then copies the new program in. The shop's data and settings are never touched: `pizza.db`, `printers.json`, `backup.json`, `cloud*.json`, `check-mute.json`, the shop's own `license-pub.js`, `backups/`, `logs/`. It writes `installed-version.txt` and a line in `update-log.txt`. Start the POS again: the database is upgraded on first start (tested on real Step 142 and Step 158 data, `test-upgrade.js`).

To go back: `update-pos.bat "<shop folder>" --undo` (or `node apply-update.js <shop folder> --undo`) puts the previous program back. If the new version already changed the data and the old one can't read it, also put back `backups/before-update-*.db` as `pizza.db`. It keeps the newest 5 data copies and 3 program copies. Tests: `test-update.js`.

## Profit & Loss: daily, weekly, monthly (Step 255)
Home > Manager > **Profit & Loss** (`/profit.html`, manager). Choose Daily, Weekly (Monday to Sunday) or Monthly and the dates. Each row: orders, net sales (orders not cancelled, less refunds), ingredients **used** (cost remembered on each order), thrown-away stock (waste, at today's cost), gross profit, all expenses written down (cash out of the drawer + paid outside it: salary, advances, petrol, rent, bills, gas…, on the day paid) and the profit with its % of sales. Ingredients are counted once: when the shop has ingredient costs, buying stock is not an expense (shown as "Stock bought"); with no costs entered, what was paid for ingredients is counted instead and the page says so. Monthly view adds **Still to pay**: monthly bills not paid for that month and salary still due (from the month of the first order on), and the profit after that. Compared with the same length of time just before. Tap a row for its expenses and a link to the full report. Download (Excel CSV) and Print. API: `GET /api/reports/pl?by=day|week|month&from=&to=`. Tests: `test-pl.js`.

## Choices the cashier must pick: Crust, Spice... (Step 256)
Menu editor > **Choices the cashier must pick**. A group has a name (Crust), the categories it is for (Pizza), its choices, whether it is a MUST, how many may be chosen, and an optional ready-picked choice. Each choice is a menu item in the category **Extras** (price 0 if free, per-size prices if not, a recipe if it uses stock), so price, stock, cost and kitchen slips work as for extras (Step 240). The cashier gets each group after the size; **Add** stays off until every MUST group has a choice. The server refuses a new line without its MUST choice (new orders, new lines in an edit, half & half), more than the allowed number, or a choice of another category's group. Lines already in an order are not checked again; deal pizzas are checked too since Step 257. A MUST group whose choices are all hidden from the menu (or have no price for that size) is not enforced. "Same as last time" uses the ready-picked choice; items still missing one are left for the cashier. API: `GET /api/option-groups` (any login), `PUT /api/option-groups` `{ groups: [...] }` (manager). Tests: `test-options.js`.

## Crust and extras on the pizzas inside a deal (Step 257)
In the deal dialog every pizza (chosen or fixed) gets its own must-choose groups (Step 256) and extras, priced for that pizza's size and added to the deal's price; **Add deal** stays off until each pizza has its MUST choices. API: a deal part may be `{ name, extras: [{ name }] }` (for a fixed pizza: `{ extras: [...] }`). Each crust / extra becomes a line under ITS pizza line (`parent_id` = the part line, price and stock like any extra). The same pizza twice with different crusts is two part lines. When the deal's quantity changes in an edit, they follow it (one kitchen line for the deal); removing the deal removes them and gives the stock back. Kitchen screen, kitchen slips (text and picture), the bill, the delivery board and the rider screen show them under their pizza. Tests: `test-dealextras.js`.

## Extras / crust on a pizza already in the order (Step 258)
Every pizza line in the cart has a **+ Extras** button (new orders and orders being edited): the current extras are ticked; add more, or (cashier) take some off, then Save. API: in `PUT /api/orders/:id` an existing line may carry `add_extras: [{ name }]`; they get today's price for the pizza's size and the pizza's quantity, and the pizza's whole set is checked again (MUST groups, how many, no duplicates). Waiters can add but not take off. Not on a deal line (its pizzas have their own, Step 257). The kitchen gets "ADDED + Extra Cheese on 2x Fajita (Large)". Order lines are always returned as "pizza, then what belongs to it" (an extra added later is shown under its pizza on the kitchen screen, slips, bill and delivery). Tests: `test-addextras.js`.

## Windows installer (Step 259)
The seller makes an offline Setup zip with `pizza-pos-seller/make-installer.bat` (see the seller README). At the shop: unzip, double-click `INSTALL.bat`, press Yes. `install-windows.js` (run by INSTALL.bat as administrator) installs to `C:\PizzaPOS\pizza-pos-server` (or `--target <folder>`), creates the start-up task (SYSTEM, at PC start), the firewall rule for port 3000 (private networks), turns off sleep on AC power, adds "Pizza POS" to the desktop and Start menu, writes `Uninstall Pizza POS.bat`, starts the POS and prints the address for phones. Already installed there: stops the POS and updates with apply-update.js (data kept, safety copy first). Tests: `test-installer.js` (Windows commands recorded, not run).

## Rider phone alerts (Step 260)
`GET /api/rider/events?since=N&wait=25&quiet=1` (role rider): the same long wait as `/api/events`, with only this rider's news: `rider_assigned` (order_no, address, zone, ready, due), `order_ready` (his waiting delivery is ready), `rider_changed` (edited: address, due), `rider_unassigned`, `rider_cancelled`. Rider-only news is not sent to `/api/events` (staff), and a wait is not woken by another rider's news. Used by the Android app 1.3 for rider logins. Tests: `test-riderevents.js`.

## Speed with a year of orders (Step 261)
`indexes.js` makes the indexes for the lookups done all day (payments / refunds / extras of an order, a rider's orders, stock moves of an order, customers' first orders...) when the server starts; an old shop gets them on its first start after the update ("Made N database indexes"). Reports' customer counts read only the period's orders plus one line per earlier customer. `node bench-year.js` (developer tool, throw-away copy) seeds a year of orders and times every main screen. Tests: `test-scale.js` (query plans + same customer numbers as before).

## Every backup is checked (Step 262)
A backup is written as `<name>.part`, then opened and checked (SQLite header, `PRAGMA quick_check`, orders / lines / staff / menu counted, at least as many orders as the shop had) and only then renamed to `<name>.db`; a broken copy is made again once, and if it is still broken it is kept as `<name>.bad` (never listed or restored) and the backup reports an error. A good backup is never overwritten by a broken one. The result is kept in the setting `backupState`; Shop check shows "last backup FAILED" at once (with the reason) and "Opened and checked: N orders..." when it is fine. After a failure the automatic backup waits 30 minutes before trying again. The copy to the second folder (USB) is compared with the backup (SHA-256). Tests: `test-backupverify.js`.

## Power cuts (Step 263)
`test-crash.js` kills the real server (SIGKILL) at random moments while it takes orders, payments, edits, refunds, cancels and cash outs, 20 times on the same database, and checks after each restart that nothing is damaged or half-saved. The database runs with `synchronous = FULL` (a finished sale is on the disk). Settings files (`printers.json`, `backup.json`, `cloud.json`, `cloud-state.json`) are written through `safefile.js`: `<file>.tmp`, fsync, old good copy kept as `<file>.bak`, then renamed; a broken file is read from `.bak`. Updates and the installer keep `*.json.bak` / `*.json.tmp` as shop data.

## Shop logo (Step 264)
Cashier > Printers > Shop logo (also on Shop setup): pick a PNG / JPG. The screen (`public/logo-tool.js`) makes a small PNG for the screens and black-and-white printer dots (dithered, up to 320 wide) and shows how it will print. Kept in the database (setting `shopLogo`, so backups and updates carry it). Printed at the top of the customer's bill in both slip styles, centred (switch: "Print the logo at the top of the bill", `logoOnBill`); never on kitchen slips. Shown on the login screen, the cashier header, the customer's track page and the order board. API: `GET /api/shop` (`logo` = time set or null), `GET /api/shop/logo.png` (no login), `PUT/DELETE /api/settings/logo` (manager). Tests: `test-logo.js`.

## Error list and support file (Step 265)
`errlog.js` keeps the table `error_log`: everything the server prints with `console.error` and every JavaScript error a screen hits (`public/auth.js` reports them to `POST /api/client-error`, max 5 per page, 30 an hour per address), the same error counted on one line (numbers ignored), at most 500 lines. An unexpected error inside a request goes to the last express error handler: saved, and the screen gets a short message. Home > Errors (manager): the list, **Download support file** (plain text: version, Install ID, computer, database size, Shop check problems, errors, newest 300 log lines; PINs, keys and customer phone numbers hidden), Copy for WhatsApp, Clear. Shop check line "Errors (last 24 hours)": yellow, red after a crash. API: `GET/DELETE /api/errors`, `GET /api/errors/support-file`. Tests: `test-errlog.js`.

## Look: Hanna Software Series (Step 266)
Every screen loads `public/theme.css` last: the Hanna palette (matte black + champagne gold, as Hanna Fitness / Hanna POS), a black title bar with a gold line and the Hanna mark, white cards, gold main buttons, gold focus ring. The kitchen screen and the customer order board use the matte black version (`<html class="hanna-dark">`). Brand files are in `public/brand/`: master SVGs (`hanna-pizza-icon.svg`, adaptive-icon foreground, wordmarks) and HD PNGs (1024 / 512 / 192 / 180 / 96, wordmark light and dark), plus `public/favicon.ico`. To make a new size, render the SVG (any browser, or Playwright). Warnings stay red. Tests: `test-theme.js`.

## Setup .exe with everything inside (Step 267)
`HannaPizzaPOS-Setup-<version>.exe` is built at GitHub (`.github/workflows/windows-setup.yml`, Inno Setup script in `pizza-pos-seller/windows-installer/`). It holds Node.js (portable) and the program with its parts; it unpacks them and runs `install-windows.js --target C:\PizzaPOS --no-browser` with that Node.js, which also keeps Node.js in `C:\PizzaPOS\node`. `start-pos.bat`, `install-autostart.bat` and `update-pos.bat` use `..\node\node.exe` when it is there, else the PC's Node.js. Uninstall from Settings > Apps keeps the data folder.
