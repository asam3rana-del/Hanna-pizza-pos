# Test checklist: Step 113 se 126 (ek hi baar mein, ~20 minute)

## 0. Pehle (Termux, server folder)
1. `sh stop-termux.sh` → `sh update-termux.sh` → `sh start-termux.sh` (Step 113 aur 125 mein server badla hai, restart zaroori)
2. `node test-cashier.js`, `node test-kitchen.js`, `node test-delivery.js`: teeno ke aakhir mein **All checks passed** aaye
3. Tamam phones/tablets ke pages refresh karein

## 1. Cashier (Step 114 se 118)
- [ ] 2-3 items ka order lagayein (ek par note "no onion", ek par size Large)
- [ ] **Order placed** box khule: items + qeemat + bara Total; **OK** se band; **Print bill** kaam kare
- [ ] **Today's orders**: har item alag line par qeemat aur note ke saath; discount/delivery/customer ki lines
- [ ] Filter ke neeche button: **full detail ↔ short** badle, refresh ke baad yaad rahe
- [ ] Order ada karein (cash): **Paid by Cash** aur bill ki raqam (wapsi ka paisa nahi)
- [ ] Order edit karke item add karein: laal **"Changed, kitchen not marked Seen yet"** aaye

## 2. Kitchen (Step 120 se 125)
- [ ] Naya order kitchen par aaye; **Totals** dabayein: kul items ki ginti
- [ ] **Start cooking** → neeche Undo patti → Undo: order wapas New
- [ ] **Mark ready** → timer "ready 0 min" (5 min peela, 10 min laal); Undo kaam kare
- [ ] **Handed over** → card ghayab → Undo: wapas Ready
- [ ] Cashier se order **Cancel** karein (kitchen mein hote hue): laal patti + teen beep + OK
- [ ] **Text** button: 125% aur 150% par teeno column screen mein fit hon

## 3. Delivery (Step 126)
- [ ] Delivery order jis ke item par note ho: board par `[no onion]` nazar aaye

## 4. Shop check (Step 113)
- [ ] Manager login → Shop check: **Space used by the program** ki hari line
- [ ] `du -sh backups logs pizza.db` se numbers kam-o-besh milen

---
Jo bhi cheez theek na chale, us ka step number aur kya dikha, mujhe bata dein.
