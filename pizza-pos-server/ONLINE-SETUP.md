# POS ko internet par lana (Step 245)

Dukaan ka Wi-Fi hamesha pehle jaisa chalta hai. Internet band ho to bhi dukaan ka kaam nahi rukta; sirf bahar se dekhna band hota hai.

Internet se kya khul sakta hai (POS > Home > **Online**, sirf manager):

| Kaun | Kya |
|---|---|
| Customer | Sirf apne order ka **tracking link** (`/track.html?t=...`): order number, kahan tak pahuncha, rider ka pehla naam, kitna paisa dena hai. Pata, phone, naam, staff kuch nahi. 36 ghante baad link band. |
| Staff | Default: **koi nahi**. Manager chahe to "Manager only" (malik ghar se reports/orders/stock dekhe) ya "All staff". |

Internet se ghalat PIN: aik address se 5 = 15 minute rok; aik ghante mein kahin se bhi 15 = saare internet logins 30 minute ruk jate hain. Har rok Staff > Activity log mein (`online.lock`). Dukaan ka Wi-Fi in se nahi rukta.

**Manager ka PIN 6 hindson ka rakhein** jab "Manager only" ya "All staff" chalu ho.

---

## Raasta 1: Cloudflare Tunnel (customer tracking + malik dono ke liye)

Router mein koi port nahi kholna, HTTPS khud milta hai.

### Pehle aazmaane ke liye (2 minute, bina account)

PC (Windows) par `cloudflared` download karein (Cloudflare ki website se) ya Termux mein:

```
pkg install cloudflared
cloudflared tunnel --url http://localhost:3000
```

Ye `https://kuch-random-naam.trycloudflare.com` deta hai. Ye **sirf test ke liye** hai: har dafa naya address, Cloudflare ki had (limits), aur band karte hi khatam. Rozana ke liye neeche wala tareeqa.

### Pakka tareeqa (rozana ke liye)

Zaroorat: Cloudflare ka free account aur aap ka apna domain (jaise `myshop.com`, saal ka kharcha), jo Cloudflare par ho.

1. Cloudflare dashboard > **Zero Trust** > **Networks** > **Tunnels** > **Create a tunnel** > **Cloudflared**. Naam: `pizza-pos`.
2. Wahan jo install command / **token** milta hai:
   - **Windows PC** (server wali): Command Prompt **as administrator**: `cloudflared.exe service install <TOKEN>`. Ab ye PC ke saath khud chalta hai.
   - **Termux phone**: `pkg install cloudflared` phir `cloudflared tunnel run --token <TOKEN>`. Isay `start-termux.sh` ke saath chalayein (aik alag Termux session mein).
3. Tunnel ke **Public Hostname** mein: subdomain `track`, domain `myshop.com`, service `http://localhost:3000`.
4. POS > Home > **Online**: "Public address" mein `https://track.myshop.com` likh kar Save.
5. Ab cashier > Today's orders > **Track** mein customer ka link aata hai aur WhatsApp ke paigham mein khud jur jata hai.

Malik ko ghar se dekhna ho: Online page par **Manager only** chunein. Ghar se `https://track.myshop.com/login.html` kholein.

**Aur zyada hifazat (ikhtiyari):** Cloudflare Zero Trust > **Access** mein aik application banayein jo poore `track.myshop.com` par email code maange, aur aik "Bypass" rule sirf `/track.html` aur `/api/track/` ke liye. Phir malik ke ilawa koi login page tak bhi nahi pahunch sakta.

---

## Raasta 2: Tailscale (sirf malik ke apne phone/laptop ke liye)

Tailscale aik private network banata hai: sirf aap ke apne devices. Customer is se tracking nahi dekh sakte.

1. Server wali PC (ya Termux wala phone) aur malik ke phone par Tailscale app install kar ke aik hi account se login.
2. Malik ka phone: `http://<server ka Tailscale naam ya 100.x.x.x>:3000`.
3. POS isay dukaan ka apna network samajhta hai (Online switch ki zaroorat nahi).

**Note:** Tailscale ka free "Personal" plan sirf ghair-commercial istemal ke liye hai; dukaan (business) ke liye un ka paid plan lena hoga. Sharten Tailscale ki website par check karein.

---

## Kya na karein

- Router mein port 3000 seedha internet par na kholein (port forwarding). POS isay bhi internet maanta hai aur rokta hai, lekin bina HTTPS ke PIN raste mein parha ja sakta hai.
- "All staff" sirf zaroorat ke waqt; kaam khatam ho to wapas "Nobody" ya "Manager only".
- Staff > Activity log mein `online.lock` aur `online.open` dekhte rahein.
