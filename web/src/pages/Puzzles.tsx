// Puzzles get their own menu entry (/puzzles): the same library as Train →
// Puzzles (components/TacticsPuzzles.tsx), without the Train tabs around it.
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { Zap } from 'lucide-react';
import TacticsPuzzles from '../components/TacticsPuzzles';

export function PuzzlesBody({ daily, onLeaveDaily }: { daily: boolean; onLeaveDaily: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <header className="hidden lg:block">
        <h1 className="page-h1 flex items-center gap-2"><Zap className="h-6 w-6 text-gold-600" />{t('train.tabs.puzzles')}</h1>
        <p className="page-sub">{t('train.puzzles.intro')}</p>
      </header>
      <TacticsPuzzles daily={daily} onLeaveDaily={onLeaveDaily} />
      <footer className="pt-2 text-center text-xs text-chesscom-400">
        {t('train.puzzles.credit')}{' '}
        <a href="https://database.lichess.org/#puzzles" target="_blank" rel="noreferrer noopener" className="underline underline-offset-2 hover:text-chesscom-600 dark:hover:text-chesscom-200">database.lichess.org</a>
      </footer>
    </>
  );
}

export default function Puzzles() {
  const [params, setParams] = useSearchParams();
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      <PuzzlesBody daily={params.get('daily') === '1'} onLeaveDaily={() => setParams({}, { replace: true })} />
    </div>
  );
}
