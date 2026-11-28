import { useState } from 'react';
import { Home as HomeIcon, Package, Mic, ReceiptText, BarChart3, BookOpen, Settings as Cog, X, Compass as Sparkles } from 'lucide-react';
import { Home, Records, Khata, Stock, Reports, Settings, Vocabulary, type Tab } from './screens';
import { Speak } from './Voice';
import { Showcase } from './Showcase';
import { Sheet, Toaster, TxnForm } from './ui';
import { useStore, type TxnType } from './store';

const NAV: { id: Tab; label: string; icon: typeof HomeIcon }[] = [
  { id: 'home', label: 'Home', icon: HomeIcon },
  { id: 'stock', label: 'Stock', icon: Package },
  { id: 'records', label: 'Records', icon: ReceiptText },
  { id: 'reports', label: 'Reports', icon: BarChart3 },
];
// wider screens also show these in the sidebar
const SIDE_EXTRA: { id: Tab; label: string; icon: typeof HomeIcon }[] = [
  { id: 'khata', label: 'Khata', icon: BookOpen },
  { id: 'settings', label: 'Profile & settings', icon: Cog },
  { id: 'discover', label: 'Discover BOLI', icon: Sparkles },
];

export default function App() {
  const { notice, dismissNotice } = useStore();
  const [tab, setTab] = useState<Tab>('home');
  const [voice, setVoice] = useState(false);
  const [form, setForm] = useState<TxnType | null>(null);
  const go = (t: Tab) => { setTab(t); window.scrollTo({ top: 0 }); };
  const active = (id: Tab) => tab === id || (id === 'settings' && tab === 'vocab');

  return (
    <div className={`app ${tab === 'discover' ? 'is-discover' : ''}`}>
      <aside className="side" aria-label="Sidebar">
        <div className="brand"><span className="brand-mark">B</span> BOLI</div>
        <button className="side-speak" onClick={() => setVoice(true)}><Mic size={18} /> Speak</button>
        {[...NAV, ...SIDE_EXTRA].map(n => (
          <button key={n.id} className={`side-btn ${active(n.id) ? 'on' : ''}`} onClick={() => go(n.id)}><n.icon size={18} />{n.label}</button>
        ))}
      </aside>

      <main>
        {notice && <div className="banner" role="alert"><span>{notice}</span><button className="icon-btn sm" onClick={dismissNotice} aria-label="Dismiss"><X size={16} /></button></div>}
        {tab === 'home' && <Home go={go} openVoice={() => setVoice(true)} openForm={setForm} />}
        {tab === 'stock' && <Stock />}
        {tab === 'records' && <Records />}
        {tab === 'reports' && <Reports />}
        {tab === 'khata' && <Khata back={() => go('home')} />}
        {tab === 'settings' && <Settings back={() => go('home')} go={go} />}
        {tab === 'vocab' && <Vocabulary back={() => go('settings')} />}
        {tab === 'discover' && <Showcase back={() => go('settings')} />}
      </main>

      <nav className="nav" aria-label="Main navigation">
        {NAV.slice(0, 2).map(n => <NavBtn key={n.id} {...n} on={active(n.id)} onClick={() => go(n.id)} />)}
        <button className="nav-speak" onClick={() => setVoice(true)} aria-label="Speak"><Mic size={24} /><span>Speak</span></button>
        {NAV.slice(2).map(n => <NavBtn key={n.id} {...n} on={active(n.id)} onClick={() => go(n.id)} />)}
      </nav>

      {voice && <Speak onClose={() => setVoice(false)} onNavigate={t => { setVoice(false); go(t); }} />}
      <Sheet open={!!form} onClose={() => setForm(null)} title="New record">
        {form && <TxnForm presetType={form} onDone={() => setForm(null)} />}
      </Sheet>
      <Toaster />
    </div>
  );
}

function NavBtn({ label, icon: Icon, on, onClick }: { label: string; icon: typeof HomeIcon; on: boolean; onClick: () => void }) {
  return <button className={`nav-btn ${on ? 'on' : ''}`} onClick={onClick} aria-current={on ? 'page' : undefined}><Icon size={21} /><span>{label}</span></button>;
}
