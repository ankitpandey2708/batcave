// `batcave browser chrome` on Windows: Batcave's add-on in the owner's everyday Chrome, linked to the gateway.
// The link is the same as on a Mac: the add-on connects out to the gateway on 127.0.0.1 over a paired, encrypted line
// (addon/link.mjs, gateway/chrome.mjs), so Chrome needs no native messaging host and nothing goes in the registry.
// Adding the add-on is the owner's own few clicks, as on a Mac without Accessibility. Google Chrome on Windows gives a program
// no supported way to add an unpacked add-on: --load-extension is gone from Google's own builds (Chrome 137), an add-on
// named in the registry must come from the Chrome Web Store, and the policies that force one in need administrator rights
// and a PC joined to a domain or managed. Driving Chrome's own pages by screen automation would work around Chrome's
// protections, so Batcave doesn't.
const ASK_OWNER = 'they run batcave browser chrome in their own terminal and follow the steps it shows';

// line(): the gateway's word on the Chrome line ({ in: 'chrome', open } once paired), soon(n): open within n half-seconds.
export async function connect({ asked, line, soon, asOwner, inTerminal }) {
  const now = await line();
  if (now?.open) { console.log('Your Chrome is already connected to Batcave.'); return 0; }
  if (!inTerminal()) {
    // Whoever has the pairing code can take the add-on's place, so an agent never gets to see it: on Windows the steps are
    // the owner's, in their own terminal.
    console.error(asked
      ? `batcave: on Windows Batcave can't add its add-on to Chrome by itself: Chrome lets only the person at it do that. Tell the owner: ${ASK_OWNER}. Nothing was asked and nothing changed.`
      : `batcave: connecting Chrome is for the owner to ask for. If they did, tell them: ${ASK_OWNER}. Nothing was asked and nothing changed.`);
    return 1;
  }
  if (now) {   // paired before, and Chrome is only closed or asleep: it comes back by itself
    if (await soon(16)) { console.log('Your Chrome is connected to Batcave again.'); return 0; }
    console.log('Your Chrome is connected to Batcave, but not open now. Open Chrome: the add-on finds Batcave by itself.\n'
      + 'If you removed the add-on or switched off Developer mode at chrome://extensions, connect it again: batcave browser chrome off, then batcave browser chrome.');
    return 0;
  }
  const r = await asOwner(['browser', 'chrome'], { quiet: true });   // a promise on Windows (the administrator prompt)
  if (r.out) process.stdout.write(r.out);
  if (r.status || !/\b[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}\b/.test(r.out || '')) return r.status || 1;
  console.log('\nWindows and Chrome let only you add an add-on, so these clicks are yours. Developer mode has to stay on: Chrome switches off add-ons loaded this way without it.\nWaiting for Chrome (press Ctrl+C to stop; the steps above still work for 10 minutes)...');
  if (await soon(1200)) { console.log('Your Chrome is connected to Batcave. The add-on updates with Batcave: nothing more to do, as long as Developer mode stays on at chrome://extensions.'); return 0; }
  console.log('Chrome did not connect in 10 minutes. Run batcave browser chrome again for a new code.'); return 1;
}
