// アプリケーションのルートコンポーネント
export function App() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-4 px-6 py-12">
      <h1 className="text-3xl font-bold tracking-tight text-slate-900">PriorGraph</h1>
      <p className="text-base text-slate-600">
        論文・技術書の前提知識を DAG 化し、予習ルートを作成するツールです。
      </p>
    </main>
  );
}
