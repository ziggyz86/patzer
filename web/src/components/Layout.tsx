import { useEffect, useState } from 'react';
import { Outlet, NavLink, useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LogOut, Home, Swords, BookOpen, Settings as SettingsIcon, Users, Server, Menu, X, BarChart3, Target, Search, Keyboard, BookMarked, ListChecks, Microscope, GraduationCap, MoreHorizontal, ChevronLeft, Puzzle } from 'lucide-react';
import UpdateNotice from './UpdateNotice';
import { useAuth } from '../state/auth';
import { cn } from '../lib/utils';
import { LogoMark, LogoLockup } from './Logo';
import { LANGUAGES, normalizeLanguage, isRtl } from '../lib/languages';
import { endSession } from '../lib/logout';
import { useIsFill, useIsImmersive } from '../state/immersive';
import { useAuthConfig } from '../lib/useAuthConfig';
import { useOngoingGames, useOngoingGamesPolling } from '../state/games';

// Games waiting on your move, on the Play entry. A <b>, not a <span>: the
// label is the link's only span.
function NavBadge({ count, className }: { count?: number; className?: string }) {
  if (!count) return null;
  return (
    <b className={cn('inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-bad px-1.5 text-[11px] font-bold leading-none text-white', className)}
       aria-label={String(count)}>
      {count > 9 ? '9+' : count}
    </b>
  );
}

// Layout — chess.com style: on a desktop a dark sidebar down the left with
// the logo, every destination (icon and title) and the account at the bottom;
// on tablets and phones a slim top bar whose menu opens the same list in a
// drawer. The sidebar scrolls on its own if a short window can't fit it.

interface LayoutProps {
  onOpenPalette?: () => void;
  onOpenShortcuts?: () => void;
}

export default function Layout({ onOpenPalette, onOpenShortcuts }: LayoutProps) {
  const { t, i18n } = useTranslation();
  const uiLang = normalizeLanguage(i18n.language);
  const { user, refresh } = useAuth();
  // AUTH_MODE=none: "Log out" would only bounce straight back in, so it is hidden.
  const { config: authConfig } = useAuthConfig();
  const nav = useNavigate();
  const location = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  // A game on a phone fills the screen with its own bottom bar.
  const immersive = useIsImmersive();
  const fill = useIsFill();
  useOngoingGamesPolling(!!user);
  const yourTurn = useOngoingGames((s) => s.yourTurn);

  // Auto-close mobile drawer and the admin menu on route change
  useEffect(() => {
    setNavOpen(false);
  }, [location.pathname]);

  // Ziggy Games: the dashboard across all the household's games (GAMES_URL), when there is one.
  const gamesUrl = authConfig.games_url ?? null;
  const gamesLabel = t('nav.games', { defaultValue: 'Ziggy Games' });
  // The game's own name under the Ziggy Games logo: "Ziggy Chess" -> "Chess".
  const gameName = t('app.name').replace(/^Ziggy\s+/i, '');

  async function logout() {
    if (await endSession()) return;
    await refresh();
    nav('/login');
  }

  function SideItem({ to, icon: Icon, label, badge }: { to: string; icon: React.ElementType; label: string; badge?: number }) {
    return (
      <NavLink
        to={to}
        end={to === '/'}
        title={label}
        className={({ isActive }) =>
          cn(
            'flex items-center gap-3 rounded-md px-3 py-2 text-[15px] font-bold transition-colors',
            isActive ? 'bg-black/30 text-white' : 'text-white/75 hover:bg-black/20 hover:text-white',
          )
        }
      >
        <Icon className="h-6 w-6 shrink-0" strokeWidth={2.2} />
        <span className="min-w-0 truncate">{label}</span>
        <NavBadge count={badge} className="ml-auto" />
      </NavLink>
    );
  }

  function MobileNavItem({ to, icon: Icon, label, badge }: { to: string; icon: React.ElementType; label: string; badge?: number }) {
    return (
      <NavLink
        to={to}
        end
        className={({ isActive }) =>
          cn(
            'flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors',
            isActive
              ? 'bg-gold-500 text-chesscom-900'
              : 'text-chesscom-200 hover:bg-chesscom-800 hover:text-white',
          )
        }
      >
        <Icon className="h-4 w-4" />
        <span>{label}</span>
        <NavBadge count={badge} className="ml-auto" />
      </NavLink>
    );
  }

  const destinations: { to: string; icon: React.ElementType; label: string; badge?: number }[] = [
    { to: '/', icon: Home, label: t('app.home') },
    { to: '/play', icon: Swords, label: t('home.playTitle'), badge: yourTurn },
    { to: '/review', icon: BookOpen, label: t('home.reviewTitle') },
    { to: '/insights', icon: BarChart3, label: t('insights.title', { defaultValue: 'Insights' }) },
    { to: '/train', icon: Target, label: t('train.nav', { defaultValue: 'Train' }) },
    { to: '/puzzles', icon: Puzzle, label: t('train.tabs.puzzles') },
    { to: '/learn', icon: GraduationCap, label: t('learn.nav') },
    { to: '/openings', icon: BookMarked, label: t('openings.nav', { defaultValue: 'Openings' }) },
    { to: '/plan', icon: ListChecks, label: t('plan.nav', { defaultValue: 'Plan' }) },
    { to: '/players', icon: Users, label: t('players.nav', { defaultValue: 'Players' }) },
    { to: '/lab', icon: Microscope, label: t('lab.nav', { defaultValue: 'Lab' }) },
  ];

  return (
    <div className={cn('flex flex-col bg-panel dark:bg-chesscom-950', isRtl(uiLang) ? 'lg:pr-[184px]' : 'lg:pl-[184px]', fill ? 'h-[100dvh] overflow-hidden' : 'min-h-screen')}>
      <UpdateNotice />
      {/* Desktop sidebar — chess.com's left rail. */}
      <aside className={cn("fixed inset-y-0 z-30 hidden w-[184px] flex-col overflow-y-auto bg-[#262522] px-2 pb-3 pt-3 text-white lg:flex [scrollbar-width:thin]", isRtl(uiLang) ? "right-0" : "left-0")}>
        {gamesUrl ? (
          <GamesBadge href={gamesUrl} name={gameName} label={gamesLabel} size={48} className="mb-3 self-start px-2 py-1" />
        ) : (
          <NavLink to="/" className="mb-3 flex items-center gap-2 px-2 py-1">
            <LogoMark size={32} />
            <span className="text-[22px] font-extrabold tracking-tight">{t('app.name')}</span>
          </NavLink>
        )}
        <nav aria-label={t('app.name')} className="space-y-0.5">
          {destinations.map((d) => <SideItem key={d.to} {...d} />)}
          {user?.role === 'admin' && (
            <div className="pt-3" role="group" aria-label={t('common.admin', { defaultValue: 'Admin' })}>
              <div className="px-3 pb-1 text-[11px] font-bold uppercase tracking-wide text-white/45">{t('common.admin', { defaultValue: 'Admin' })}</div>
              <SideItem to="/admin/users" icon={Users} label={t('admin.users')} />
              <SideItem to="/admin/system" icon={Server} label={t('admin.system')} />
            </div>
          )}
        </nav>

        <div className="mt-auto space-y-1 pt-4">
          {onOpenPalette && (
            <button
              onClick={onOpenPalette}
              className="flex w-full items-center gap-3 rounded-md bg-black/25 px-3 py-2 text-sm font-semibold text-white/70 hover:bg-black/35 hover:text-white"
              title={t('palette.open')}
            >
              <Search className="h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate text-start">{t('palette.search', { defaultValue: 'Search' })}</span>
              <kbd className="font-mono text-[11px] text-white/45">⌘K</kbd>
            </button>
          )}
          <div className="flex flex-wrap gap-0.5 px-1 py-1 text-[11px]">
            {LANGUAGES.map((l) => (
              <button
                key={l.code}
                onClick={() => i18n.changeLanguage(l.code)}
                className={cn('flex-1 rounded px-1 py-0.5 font-bold transition-colors', uiLang === l.code ? 'bg-white/15 text-white' : 'text-white/45 hover:text-white')}
              >{l.short}</button>
            ))}
          </div>
          <NavLink
            to="/settings"
            className={({ isActive }) => cn('flex items-center gap-2.5 rounded-md px-2 py-1.5', isActive ? 'bg-black/30' : 'hover:bg-black/20')}
            title={`${user?.profile.display_name ?? ''} @${user?.username ?? ''}`}
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-black/30 text-lg leading-none">{user?.profile.avatar_emoji ?? '♟'}</span>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-sm font-bold">{user?.profile.display_name}</span>
              <span className="block truncate text-[11px] text-white/50">@{user?.username}</span>
            </span>
            <SettingsIcon className="h-4 w-4 shrink-0 text-white/60" />
          </NavLink>
          <div className="flex items-center gap-1">
            {onOpenShortcuts && (
              <button
                onClick={onOpenShortcuts}
                className="rounded-md p-2 text-white/60 hover:bg-black/20 hover:text-white"
                title={t('shortcuts.title', { defaultValue: 'Keyboard shortcuts' })}
              >
                <Keyboard className="h-4 w-4" />
              </button>
            )}
            {!authConfig.auth_disabled && (
              <button
                onClick={logout}
                className="ml-auto flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm font-semibold text-white/60 hover:bg-bad/20 hover:text-white"
                title={t('common.logout')}
              >
                <LogOut className="h-4 w-4" />
                {t('common.logout')}
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* Tablet / phone top bar. */}
      <header className="sticky top-0 z-30 bg-[#262522] text-white shadow-soft lg:hidden">
        <div className="flex h-14 items-center gap-2 px-3 sm:px-6">
          {immersive && (
            <button
              onClick={() => (window.history.length > 1 ? nav(-1) : nav('/'))}
              className="-ml-1 rounded-md p-1.5 text-white/80 hover:bg-black/20"
              aria-label={t('common.back')}
              title={t('common.back')}
            >
              <ChevronLeft className="h-6 w-6" />
            </button>
          )}
          {gamesUrl ? (
            <GamesBadge href={gamesUrl} name={gameName} label={gamesLabel} size={30} className="py-0.5" />
          ) : (
            <NavLink to="/" className="flex shrink-0 items-center gap-2">
              <LogoMark size={28} />
              <span className="text-lg font-extrabold tracking-tight">{t('app.name')}</span>
            </NavLink>
          )}
          <div className="ml-auto flex items-center gap-1">
            {onOpenPalette && (
              <button onClick={onOpenPalette} className="rounded-md p-2 text-white/70 hover:bg-black/20 hover:text-white" title={t('palette.open')}>
                <Search className="h-5 w-5" />
              </button>
            )}
            <button onClick={() => setNavOpen(true)} className="rounded-md p-2 text-white/80 hover:bg-black/20" aria-label={t('common.menu', { defaultValue: 'Menu' })}>
              <Menu className="h-5 w-5" />
            </button>
          </div>
        </div>
      </header>

      {/* Mobile drawer */}
      {navOpen && (
        <>
          <div className="fixed inset-0 z-40 bg-black/50 lg:hidden" onClick={() => setNavOpen(false)} />
          <aside className="fixed inset-y-0 right-0 z-50 flex w-72 max-w-[85vw] flex-col overflow-y-auto bg-[#262522] p-4 text-white lg:hidden">
            <div className="mb-3 flex items-center justify-between">
              <LogoLockup size={24} />
              <button onClick={() => setNavOpen(false)} className="rounded-lg p-1.5 text-chesscom-300 hover:bg-chesscom-800">
                <X className="h-5 w-5" />
              </button>
            </div>
            {user && (
              <NavLink
                to="/settings"
                className="mb-3 flex items-center gap-2 rounded-lg bg-chesscom-800/60 px-3 py-2 hover:bg-chesscom-800"
              >
                <span className="text-xl leading-none">{user.profile.avatar_emoji ?? '♟'}</span>
                <div className="min-w-0 flex-1 leading-tight">
                  <div className="truncate text-sm font-medium">{user.profile.display_name}</div>
                  <div className="truncate text-xs text-chesscom-400">@{user.username}</div>
                </div>
              </NavLink>
            )}
            <nav className="space-y-1">
              <MobileNavItem to="/" icon={Home} label={t('app.home')} />
              <MobileNavItem to="/play" icon={Swords} label={t('home.playTitle')} badge={yourTurn} />
              <MobileNavItem to="/review" icon={BookOpen} label={t('home.reviewTitle')} />
              <MobileNavItem to="/insights" icon={BarChart3} label={t('insights.title', { defaultValue: 'Insights' })} />
              <MobileNavItem to="/train" icon={Target} label={t('train.nav', { defaultValue: 'Train' })} />
              <MobileNavItem to="/puzzles" icon={Puzzle} label={t('train.tabs.puzzles')} />
              <MobileNavItem to="/learn" icon={GraduationCap} label={t('learn.nav')} />
              <MobileNavItem to="/openings" icon={BookMarked} label={t('openings.nav', { defaultValue: 'Openings' })} />
              <MobileNavItem to="/plan" icon={ListChecks} label={t('plan.nav', { defaultValue: 'Plan' })} />
              <MobileNavItem to="/players" icon={Users} label={t('players.nav', { defaultValue: 'Players' })} />
              <MobileNavItem to="/lab" icon={Microscope} label={t('lab.nav', { defaultValue: 'Lab' })} />
              <MobileNavItem to="/settings" icon={SettingsIcon} label={t('common.settings')} />
              {user?.role === 'admin' && (
                <>
                  <div className="px-3 pt-4 pb-1 text-[11px] uppercase tracking-wide text-chesscom-400">{t('common.admin')}</div>
                  <MobileNavItem to="/admin/users" icon={Users} label={t('admin.users')} />
                  <MobileNavItem to="/admin/system" icon={Server} label={t('admin.system')} />
                </>
              )}
            </nav>
            <div className="mt-auto space-y-2 pt-6">
              <div className="flex gap-1">
                {LANGUAGES.map((l) => (
                  <button key={l.code} onClick={() => i18n.changeLanguage(l.code)} className={cn('flex-1 rounded-lg px-2 py-1 text-xs', uiLang === l.code ? 'bg-gold-500 text-chesscom-900' : 'bg-chesscom-800 text-chesscom-200')}>{l.short}</button>
                ))}
              </div>
              {!authConfig.auth_disabled && (
                <button onClick={logout} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-chesscom-200 hover:bg-chesscom-800">
                  <LogOut className="h-4 w-4" />
                  {t('common.logout')}
                </button>
              )}
            </div>
          </aside>
        </>
      )}

      {/* Main content */}
      <main className={cn('flex-1', fill && 'min-h-0', !immersive && 'pb-[calc(4rem+env(safe-area-inset-bottom))] lg:pb-0')}>
        <div className={fill ? 'h-full' : 'mx-auto max-w-7xl px-3 py-4 sm:px-6 sm:py-6'}>
          <Outlet />
        </div>
      </main>

      {/* Phone tab bar, like a mobile app: the four places used most, and
          everything else behind More. */}
      {!immersive && (
        <nav
          aria-label={t('common.menu', { defaultValue: 'Menu' })}
          className="fixed inset-x-0 bottom-0 z-30 border-t border-black/30 bg-[#262522] text-white lg:hidden"
          style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          data-testid="tab-bar"
        >
          <div className="mx-auto flex h-16 max-w-xl items-stretch">
            {destinations.filter((d) => ['/', '/play', '/puzzles', '/learn'].includes(d.to)).map(({ to, icon: Icon, label, badge }) => (
              <NavLink
                key={to}
                to={to}
                end={to === '/'}
                className={({ isActive }) => cn(
                  'flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-bold transition-colors',
                  isActive ? 'text-white' : 'text-white/55',
                )}
              >
                {({ isActive }) => (
                  <>
                    <div className="relative">
                      <Icon className={cn('h-6 w-6', isActive && 'text-green-400')} strokeWidth={2.2} />
                      <NavBadge count={badge} className="absolute -right-3 -top-1.5" />
                    </div>
                    <span className="max-w-full truncate px-1">{label}</span>
                  </>
                )}
              </NavLink>
            ))}
            <button
              onClick={() => setNavOpen(true)}
              className="flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-bold text-white/55"
            >
              <MoreHorizontal className="h-6 w-6" strokeWidth={2.2} />
              <span>{t('play.more')}</span>
            </button>
          </div>
        </nav>
      )}

    </div>
  );
}

// Ziggy Games' logo, top left when GAMES_URL is set, with this game's name under it. It goes to the dashboard.
function GamesBadge({ href, name, label, size, className }: { href: string; name: string; label: string; size: number; className?: string }) {
  return (
    <a
      href={href}
      title={label}
      aria-label={`${label}: ${name}`}
      data-testid="games-link"
      className={cn('group inline-flex shrink-0 flex-col items-center gap-1 rounded-lg transition active:scale-95', className)}
    >
      <img src="/ziggy-games.svg" alt="" width={size} height={size} className="rounded-[22%] shadow-[0_6px_18px_-8px_rgb(0_0_0/0.6)] transition group-hover:brightness-110" />
      <span className={cn('font-extrabold leading-none tracking-tight text-white', size >= 40 ? 'text-sm' : 'text-[10px]')}>{name}</span>
    </a>
  );
}
