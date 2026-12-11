import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { BarChart3, ChevronLeft, ChevronRight, CircleUserRound, Gamepad2, LayoutDashboard, Menu, Search, Settings, Trophy, Undo2, Users, X } from 'lucide-react';
import packageJson from '../../package.json';
import { cn } from '../lib/utils';
import { RecoveryBoundary } from './RecoveryBoundary';
import type { ShellCommand } from './CommandPalette';
import ManagementSyncStatus from './ManagementSyncStatus';

export type { ShellCommand } from './CommandPalette';

const CommandPalette = lazy(() => import('./CommandPalette'));
const AppUpdateNotice = lazy(() => import('./AppUpdateNotice'));

export type PrimaryDestination = 'floor' | 'players' | 'games' | 'tournaments' | 'reports' | 'settings';

type AppShellProps = {
  active: PrimaryDestination;
  clubName: string;
  operator?: string;
  saveState?: string;
  syncLabel?: string;
  syncWarning?: boolean;
  onReviewSync?: () => void;
  canUndo?: boolean;
  undoLabel?: string;
  onUndo?: () => void;
  onNavigate: (destination: PrimaryDestination) => void;
  onSignOut: () => void;
  commands?: ShellCommand[];
  children: ReactNode;
};

const destinations = [
  { id: 'floor', label: 'Floor', icon: LayoutDashboard },
  { id: 'players', label: 'Players', icon: Users },
  { id: 'games', label: 'Games', icon: Gamepad2 },
  { id: 'tournaments', label: 'Tournaments', icon: Trophy },
  { id: 'reports', label: 'Reports', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: Settings }
] as const;

export default function AppShell({ active, clubName, operator, saveState, syncLabel, syncWarning, onReviewSync, canUndo = false, undoLabel, onUndo, onNavigate, onSignOut, commands = [], children }: AppShellProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const commandReturnFocusRef = useRef<HTMLElement | null>(null);
  const commandSelectionRef = useRef<Pick<HTMLInputElement, 'selectionStart' | 'selectionEnd' | 'selectionDirection'> | null>(null);
  const rememberCommandOpener = useCallback((element: HTMLElement) => {
    commandReturnFocusRef.current = element;
    commandSelectionRef.current = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
      ? { selectionStart: element.selectionStart, selectionEnd: element.selectionEnd, selectionDirection: element.selectionDirection }
      : null;
  }, []);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (!commandOpen && document.activeElement instanceof HTMLElement) rememberCommandOpener(document.activeElement);
        setCommandOpen(!commandOpen);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [commandOpen, rememberCommandOpener]);

  const navigate = (destination: PrimaryDestination) => { onNavigate(destination); setMobileOpen(false); };
  const defaultCommands: ShellCommand[] = destinations.map((item) => ({ id: `open-${item.id}`, label: `Open ${item.label}`, group: 'Navigation', action: () => navigate(item.id) }));

  return (
    <div className={cn('orbit-shell', collapsed && 'sidebar-collapsed', mobileOpen && 'mobile-sidebar-open')}>
      <button className="orbit-mobile-menu" onClick={() => setMobileOpen(true)} aria-label="Open navigation"><Menu size={20} /></button>
      <aside className="orbit-sidebar">
        <div className="orbit-sidebar-brand"><img src="./orbit-icon.png" alt="" /><span>Orbit</span><button onClick={() => setCollapsed((value) => !value)} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>{collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}</button></div>
        <button className="orbit-command-trigger" onClick={(event) => {
          rememberCommandOpener(event.currentTarget);
          setCommandOpen(true);
        }}><Search size={17} /><span>Search or jump to</span><kbd>Ctrl K</kbd></button>
        <nav className="orbit-sidebar-nav">
          {destinations.map(({ id, label, icon: Icon }) => <button key={id} className={active === id ? 'active' : ''} onClick={() => navigate(id)} title={label}><Icon size={19} /><span>{label}</span></button>)}
        </nav>
        <div className="orbit-sidebar-footer">
          <div className="orbit-account-summary"><CircleUserRound size={20} /><div><strong>{operator || 'No operator'}</strong><span>{clubName}</span></div></div>
          <ManagementSyncStatus saveState={saveState} syncLabel={syncLabel} syncWarning={syncWarning} onReviewSync={onReviewSync} />
          <button
            aria-label={canUndo ? `Undo ${undoLabel || 'last action'}` : 'Nothing to undo'}
            className="orbit-undo"
            disabled={!canUndo}
            onClick={onUndo}
            title={canUndo ? `Undo ${undoLabel || 'last action'}` : 'Nothing to undo'}
            type="button"
          ><Undo2 size={15} /><span>Undo {canUndo && undoLabel ? undoLabel.toLowerCase() : 'last action'}</span></button>
          <div className="orbit-version" aria-label={`Orbit version ${packageJson.version}`}>Version {packageJson.version}</div>
          <button className="orbit-signout" onClick={onSignOut}>Sign out</button>
        </div>
        <button className="orbit-mobile-close" onClick={() => setMobileOpen(false)} aria-label="Close navigation"><X size={20} /></button>
      </aside>
      <div className="orbit-mobile-scrim" onClick={() => setMobileOpen(false)} />
      <div className="orbit-shell-content">
        {typeof window.tableManagerDesktop?.getUpdateStatus === 'function' && typeof window.tableManagerDesktop.onUpdateStatus === 'function' && (
          <RecoveryBoundary label="Desktop update notice"><Suspense fallback={null}><AppUpdateNotice /></Suspense></RecoveryBoundary>
        )}
        {children}
      </div>
      <nav className="orbit-bottom-nav">{destinations.slice(0, 3).map(({ id, label, icon: Icon }) => <button key={id} className={active === id ? 'active' : ''} onClick={() => navigate(id)}><Icon size={20} /><span>{label}</span></button>)}<button onClick={() => setMobileOpen(true)}><Menu size={20} /><span>More</span></button></nav>

      <Dialog.Root open={commandOpen} onOpenChange={setCommandOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="command-overlay" />
          <Dialog.Content className="command-dialog" onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = commandReturnFocusRef.current;
            if (!target?.isConnected) return;
            target.focus();
            const selection = commandSelectionRef.current;
            if (document.activeElement === target && selection && selection.selectionStart !== null && selection.selectionEnd !== null &&
              (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
              target.setSelectionRange(selection.selectionStart, selection.selectionEnd, selection.selectionDirection ?? undefined);
            }
          }}>
            <Dialog.Title className="sr-only">Command palette</Dialog.Title>
            <RecoveryBoundary label="Command palette">
              <Suspense fallback={<p role="status">Loading commands...</p>}>
                <CommandPalette commands={[...defaultCommands, ...commands]} onSelect={(item) => { setCommandOpen(false); item.action(); }} />
              </Suspense>
            </RecoveryBoundary>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
