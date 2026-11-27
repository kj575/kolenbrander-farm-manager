import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { createSupabaseApi } from './data/supabaseApi';
import { createDemoApi } from './data/demoApi';
import './styles.css';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
const api = url && key ? createSupabaseApi(url, key) : createDemoApi();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App api={api} />
  </React.StrictMode>,
);
