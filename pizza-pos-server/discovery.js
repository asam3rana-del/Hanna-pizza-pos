// Lets the Android app find this server by itself (no typing of the IP address).
// The phone shouts "PIZZAPOS-DISCOVER?" on the Wi-Fi (UDP port 47310) and the server answers with its name and port.
// Uses only Node's built-in dgram. If it cannot start (port busy, no permission) the POS still works normally.
const dgram = require("dgram");

const DISCOVERY_PORT = Number(process.env.DISCOVERY_PORT) || 47310;
const MAGIC = "PIZZAPOS-DISCOVER?";

function start({ httpPort, shopName }) {
  const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
  sock.on("error", (e) => { console.error("Server discovery is off:", e.message); try { sock.close(); } catch {} });
  sock.on("message", (msg, rinfo) => {
    if (msg.length > 64 || msg.toString("utf8").trim() !== MAGIC) return;      // ignore everything else
    const reply = Buffer.from(JSON.stringify({ app: "pizza-pos", v: 1, name: String(shopName() || "Pizza Shop").slice(0, 40), port: Number(httpPort) }));
    sock.send(reply, rinfo.port, rinfo.address);
  });
  sock.bind(DISCOVERY_PORT, "0.0.0.0");
  return sock;
}

module.exports = { start, DISCOVERY_PORT, MAGIC };
