/** Shown instead of the app until a login is set up. Self-contained, because nothing else is served then. */
export const setupPage = (problem: string) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Setup needed · HorizonEA</title>
<style>
:root { color-scheme: light dark; --bg: light-dark(#f6f7f9, #0f1012); --fg: light-dark(#191919, #efefef); --card: light-dark(#fff, #191919); --border: light-dark(#e2e4e8, #2e2f31); --muted: light-dark(#5f6368, #a0a0a0); }
body { margin: 0; min-height: 100dvh; display: grid; place-items: center; background: var(--bg); color: var(--fg); font: 15px/1.6 system-ui, sans-serif; }
main { max-width: 34rem; margin: 1rem; padding: 1.75rem 2rem; background: var(--card); border: 1px solid var(--border); border-radius: 12px; }
h1 { margin: 0 0 .5rem; font-size: 1.25rem; }
p { margin: .75rem 0 0; overflow-wrap: break-word; }
small { color: var(--muted); }
</style>
</head>
<body>
<main>
<h1>HorizonEA needs a login</h1>
<p>${problem.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}</p>
<p><small>The README explains each setting under “Users and sign-in”. This page disappears after a restart with a complete setup.</small></p>
</main>
</body>
</html>
`;
