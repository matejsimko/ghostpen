import { useUI } from './store';
import { Landing } from './ui/Landing';
import { Studio } from './ui/Studio';

export function App() {
  const screen = useUI((s) => s.screen);
  return screen === 'landing' ? <Landing /> : <Studio />;
}
