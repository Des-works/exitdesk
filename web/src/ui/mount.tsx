import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';

export function mount(el: HTMLElement) {
  createRoot(el).render(<App />);
}
