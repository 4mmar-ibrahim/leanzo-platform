import { customerChannelLabels, type CustomerAcquisition as Acquisition } from '@/lib/customerOrigins';

export function CustomerAcquisition({ data, loading }: { data?: Acquisition; loading?: boolean }) {
  return (
    <section className="space-y-2" aria-label="قنوات اكتساب العملاء">
      <div>
        <h4 className="text-sm font-bold">قنوات اكتساب العملاء</h4>
        <p className="text-xs text-slate-500 dark:text-slate-400">حسب القناة المسجّلة للعملاء الجدد في الفترة المختارة</p>
      </div>
      {loading ? (
        <div role="status" aria-label="جاري تحميل قنوات العملاء" className="h-14 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
      ) : !data ? (
        <p className="text-xs text-slate-500">بيانات القنوات غير متاحة حاليًا.</p>
      ) : data.total === 0 ? (
        <p className="text-xs text-slate-500">لا يوجد عملاء جدد في الفترة المحددة.</p>
      ) : (
        <dl className="grid grid-cols-2 gap-2 text-xs">
          {data.channels.map(channel => (
            <div key={channel.source} className="rounded-xl border bg-slate-50 p-2.5 dark:bg-[#041728]">
              <dt className="text-slate-500 dark:text-slate-400">{customerChannelLabels[channel.source] ?? customerChannelLabels.unknown}</dt>
              <dd className="font-bold"><bdi dir="ltr">{channel.percentage}%</bdi> · {channel.count} من {data.total}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
