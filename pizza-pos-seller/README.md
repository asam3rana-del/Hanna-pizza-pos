# pizza-pos-seller (sirf Hanna Solutions ke liye)

**Ye folder kabhi kisi dukaan ko na dein.** Is mein license key banane ka tool hai.

## Pehli dafa (sirf aik baar)

```
cd pizza-pos-seller
node make-key.js init "Hanna Solutions 03xx-xxxxxxx"
```

- `seller-private-key.pem` banti hai. Ye **raaz** hai: kisi ko na bhejein, aur aik copy USB par alag rakhein.
  Agar ye gum ho gayi to jin dukaanon ke paas purani `license-pub.js` hai, unke liye nayi key nahi ban sakegi.
- `../pizza-pos-server/license-pub.js` banti hai. Is mein sirf **public** hissa (key check karne ke liye) aur aap ka naam/phone hai. Ye har dukaan ki copy mein jati hai.

## Nayi dukaan ko program dena

```
node make-shop-copy.js
```

`../shop-copy/pizza-pos-server` ban jata hai: bina database, backup, logs, printer settings aur bina is seller folder ke. Usay zip kar ke dukaan ko dein.
Dukaan ko 14 din ka free trial milta hai.

## Dukaan ki key banana

1. Dukaan ka manager **Home > License** kholta hai aur Install ID bhejta hai (jaise `ABCD-EFGH-JKLM`, WhatsApp button bhi hai).
2. Aap:
   ```
   node make-key.js key ABCD-EFGH-JKLM "Roma Pizza" 2027-11-30   (us din tak)
   node make-key.js key ABCD-EFGH-JKLM "Roma Pizza" never        (hamesha ke liye)
   ```
3. Jo `PPOS1-...` key aaye wo WhatsApp par bhej dein. Manager usay License page par paste kar ke **Save key** dabata hai.

Har key `keys-issued.csv` mein likhi jati hai (number, tareekh, Install ID, dukaan, kab tak).
Key ke andar kya hai, ye dekhne ke liye: `node make-key.js show PPOS1-...`

## Kya hota hai

| Halat | Naye order | Baqi sab (purane order, payment, reports, backup) |
|---|---|---|
| Trial (14 din) | chalte hain, upar peeli patti | chalta hai |
| Key, end date se 7 din pehle | chalte hain, peeli patti | chalta hai |
| End date ke baad 7 din | chalte hain, laal patti | chalta hai |
| Trial / license khatam | **ruk jate hain** | chalta hai |
| Backup nayi PC par khola (naya Install ID) | 7 din purani key se, phir nayi key chahiye | chalta hai |

PC ki ghari peeche karne se trial nahi barhta.

**Imaandari ki baat:** program saada JavaScript hai, to koi programmer code badal kar ye rok hata sakta hai. Ye aam copy aur muft istemal ko rokta hai, kisi mahir ko nahi.

## Step 259: Setup for a shop (Windows installer)
On YOUR PC (Windows, Node.js 22+, internet on): double-click `make-installer.bat` (or `node make-installer.js`).
It makes a clean shop copy, downloads the needed parts (express, ws) and the Node.js 22 LTS installer for Windows (checked against nodejs.org's SHA-256, kept in `node-cache\` for next time), and makes `..\PizzaPOS-Setup-<version>.zip`.
At the shop: unzip, double-click `INSTALL.bat`, press Yes. No internet needed there. It installs Node.js if missing, copies the program to `C:\PizzaPOS\pizza-pos-server`, makes it start when the PC turns on, opens the firewall for phones, keeps the PC awake, puts "Pizza POS" on the desktop and Start menu, writes `C:\PizzaPOS\Uninstall Pizza POS.bat`, starts it and opens the browser.
The SAME zip updates a shop that already has Pizza POS in `C:\PizzaPOS`: it stops the POS, puts the new files in with apply-update.js (data and settings untouched, safety copy first) and starts it again.

## Step 267: one Setup .exe with everything inside (recommended)
The repository builds it at GitHub: Actions > "Windows Setup (.exe)" (it also runs by itself on every push to main or to a step-* branch). It puts the program, its parts (express, ws) and Node.js for Windows (portable, SHA-256 checked) inside `HannaPizzaPOS-Setup-<version>.exe` (the run's Artifacts). At the shop: run the .exe, press Yes / Next. No internet, nothing else to install. The same .exe updates a PC that already has it (data kept).
**Licence keys:** run `node make-key.js init "Hanna Solutions 03xx-xxxxxxx"` ONCE on your own PC or phone (Termux), keep `seller-private-key.pem` safe, and put the whole text of `pizza-pos-server/license-pub.js` into GitHub: repository Settings > Secrets and variables > Actions > New repository secret, name `LICENSE_PUB_JS`. Without it the .exe is named `-TRIAL-ONLY` (14-day trial, can not take keys).
The .exe is not signed, so Windows may say "Windows protected your PC": More info > Run anyway. (A code-signing certificate removes this; it costs money every year.)
Sources: `pizza-pos-seller/windows-installer/` (Inno Setup script, setup icon, wizard pictures), `.github/workflows/windows-setup.yml`.
