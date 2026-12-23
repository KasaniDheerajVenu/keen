import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'motion/react';
import '@fontsource-variable/sora';
import '@fontsource-variable/manrope';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';
import { App } from './App';

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000, refetchOnWindowFocus: false } } });
createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={client}>
  <MotionConfig reducedMotion="user" transition={{ duration: .24, ease: [0.2, 0.8, 0.2, 1] }}><BrowserRouter><App /></BrowserRouter></MotionConfig>
</QueryClientProvider></StrictMode>);
