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
        The app talks to your own computer, over your own Tailscale network. It sends usage data only if you pick Share,
        as the next section says.
      </p>
      <p>
        It keeps the pairing with your computer in the iOS Keychain, and the list of your chats on the device. A message
        you write, and any photo you add, stays in the app until you tap Send, which hands it to your computer. If you
        back up your device, the backup can hold it too. Your computer sends your messages and photos to the AI services
        chosen for each chat. Forget deletes the pairing and the list from the device, and tries to delete your unsent
        messages there too. A message or photo you sent, even one your computer refused, can stay on your computer.
      </p>
      <p>
        The app uses the camera to scan the pairing code your computer shows, and to take a photo you add to a message.
        A photo goes to your computer when you tap Send. In the demo, nothing leaves the device.
      </p>
      <h2>Usage data</h2>
      <p>
        Usage data is off unless you pick Share. The iPhone and iPad app asks once you pair it with your computer, and
        never in the demo. It sends only for things you do in a real pairing, so the demo sends nothing. A message you
        sent before Forget can still report when your computer takes it. The Mac app asks in a bar over the chat once
        a project holds a part, such as one the agent built. Don't share, or no answer, keeps it off. A build of an app
        made without a PostHog project never asks and sends nothing.
      </p>
      <p>
        If you pick Share, an app sends an event when you open it, when you open one of its screens, and when your
        computer takes a message you sent. The iPhone and iPad app also sends one when you pair it.
        The Mac app also sends one when you change a size of a part, without the size. Each event holds
        only its name, the screen or the feature, which app sent it (iPhone and iPad, or Mac), the mode the app was
        built in (production or development), the app version, the time, a random id for the event, a random id for the
        app, and the app's PostHog project key, which is the same for everyone. It never holds your messages, file
        names, folders, the agent's replies, or personal data such as your name or email.
      </p>
      <p>
        The events go to PostHog, an analytics service. Each app makes its random id on its own device, and nothing
        links it to you, to an account, or to your other devices. The apps ask PostHog to make no profile for the id and
        to look up no location. Like any internet service, PostHog receives your network address with each event.
      </p>
      <p>
        To turn it off, open Settings, then Privacy on the iPhone and iPad or Updates and privacy on the Mac, and turn
        off Share usage data. Off stops new events at
        once. Events already being sent when you turn it off can still finish. Off also replaces the random id, so
        events after you turn it on again do not link to the ones before. Events sent before you turned it off stay with
        PostHog.
      </p>
    </main>
    <SiteFooter page="privacy" />
  </StrictMode>,
);
