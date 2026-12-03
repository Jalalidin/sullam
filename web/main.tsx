import './styles/fonts.css';
import './styles/palette.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/shell.css';
import './styles/desktop.css';
import './styles/phone.css';
// Markdown and the assistant's parts appear in every area, so their styles load with the frame.
import './agent/agent.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { markDesktop } from './lib/desktop.ts';
import { watchViewport } from './lib/viewport.ts';
import { preloadPhoneSheet } from './ui/sheet-loader.ts';
import { startEmbed } from './lib/embed.ts';
import { listenForSaves } from './agent/attachments.tsx';

markDesktop();
watchViewport();
preloadPhoneSheet();
listenForSaves();
startEmbed();
createRoot(document.getElementById('root')!).render(<App />);
