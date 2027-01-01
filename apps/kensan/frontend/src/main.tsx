import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { QuickDiaryPage } from "./pages/QuickDiaryPage";
import "./index.css";

// 一行日記の起動時は全文エディタやダッシュボードを読み込まない。
const App = lazy(() => import("./App"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/daily/write" element={<QuickDiaryPage />} />
        <Route path="*" element={<Suspense fallback={null}><App /></Suspense>} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
