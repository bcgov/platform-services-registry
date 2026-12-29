export default function ComingSoon({ title, ticket }: { title: string; ticket: string }) {
  return (
    <div className="flex flex-col py-4">
      <h1 className="text-3xl font-semibold text-gray-900 mb-6 tracking-wider">{title}</h1>
      <p className="text-gray-700">This page is not built yet ({ticket}).</p>
    </div>
  );
}
