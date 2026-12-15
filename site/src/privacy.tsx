import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { SiteFooter } from "./components/SiteFooter";
import { SiteHeader } from "./components/SiteHeader";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("privacy.html is missing #root");

createRoot(root).render(
  <StrictMode>
    <SiteHeader home={import.meta.env.BASE_URL} label="Materialize 3D, home" solid />
    <main className="privacy" id="main">
      <h1>Privacy</h1>
      <p>
        This page sets no cookies and runs no analytics. It saves your light or dark choice in your browser. Cloudflare
        hosts the page. Downloads come from GitHub.
      </p>
      <h2>The iPhone and iPad app</h2>
      <p>
        The app talks only to your own computer, over your own Tailscale network. It sends nothing to us, and it runs no
        analytics.
      </p>
      <p>
        It keeps the pairing with your computer in the iOS Keychain, and the list of your chats on the device. A message
        you write stays on the device until you tap Send, which hands it to your computer. Forget deletes the pairing
        and the list from the device, and tries to delete your unsent messages there too. A message or photo you sent, even one your computer refused,
        can stay on your computer.
      </p>
      <p>
        The app uses the camera to scan the pairing code your computer shows, and to take a photo you add to a message.
        A photo goes to your computer when you tap Send. In the demo, nothing leaves the device.
      </p>
    </main>
    <SiteFooter page="privacy" />
  </StrictMode>,
);
