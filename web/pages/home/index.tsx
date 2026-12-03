// Home area: a new chat (/), a conversation (/chat/:id) and a meeting (/meeting/:id).
import './home.css';
import '../../agent/agent.css';
import type { AreaDef, PageRoute } from '../../lib/area.ts';
import { AREA } from '../../routes.tsx';
import { HomePage } from './Home.tsx';
import { EMBED } from '../../lib/embed.ts';
import { EmbedHome } from '../../shell/Embed.tsx';
import { ChatPage } from './Chat.tsx';
import { MeetingPage } from './Meeting.tsx';
import { History } from '../../shell/History.tsx';

// Label, icon and order are listed once in web/routes.tsx. The chat history is the sidebar's default
// list (shell/History.tsx); it is named here so this area and routes.tsx agree that it has one.
export const area: AreaDef = { ...AREA.home, Sidebar: History };

export const routes: PageRoute[] = [
  { path: '/', area: 'home', render: (_p, route) => (EMBED ? <EmbedHome /> : <HomePage route={route} />) },
  { path: '/chat/:id', area: 'home', flush: true, render: (p) => <ChatPage key={p.id} id={p.id!} /> },
  { path: '/meeting/:id', area: 'home', flush: true, render: (p) => <MeetingPage key={p.id} id={p.id!} /> },
];
