export default function MapUnavailable({ reason }: { reason: string }) {
  return (
    <div className="absolute inset-0 short:static flex items-end justify-center p-3 pb-10 sm:items-center sm:pl-[28rem]">
      <p role="status" className="rounded-xl bg-amber-100 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-300">
        {reason}. La búsqueda y el planificador funcionan igual.
      </p>
    </div>
  );
}
