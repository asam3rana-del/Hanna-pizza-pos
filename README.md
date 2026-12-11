# Hanna Pizza POS

Offline pizza shop POS (Node.js + SQLite) for a PC or an Android phone (Termux), with cashier, waiter, kitchen, rider, delivery, stock, cash drawer, reports, backup and license keys. By Hanna Solutions.

- `pizza-pos-server/`: the program. Start here: `pizza-pos-server/README.md`. Tests: `node test-all.js`.
- `pizza-pos-seller/`: seller tools (license keys, Windows Setup maker). The private key made by `make-key.js init` stays on the seller's PC and is never committed.
- `README-START-HERE.txt`: short Roman Urdu steps.
- `Pizza-POS-Working-Details-and-Plan.md`: every step and the shop test list.
- The Android app is in its own repository: `pizza-pos-android`.
