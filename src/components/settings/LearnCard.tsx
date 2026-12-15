import { Card } from '@/components/ui/Card';
import { Icon } from '@/components/ui/Icon';
import { Field, TextInput, Select, Toggle } from '@/components/ui/Field';
import { useSettingsForm } from './useSettingsForm';
import type { Settings, Theme } from '@/types';

/**
 * 学习分组（M8.2）：日常会调的四个参数放在面上，
 * 置信度算法 / Elo 系数 / token 预算折进原生 <details>（高级的东西不占首屏，但依然点得到、键盘可达）。
 */
export function LearnCard() {
  const { settings, set, error } = useSettingsForm();

  const numberSetter = (field: 'eloK' | 'eloKItem' | 'tokenBudget') => (raw: string) => {
    const value = Number(raw);
    if (Number.isFinite(value)) set({ [field]: value } as Partial<Settings>);
  };

  return (
    <Card>
      <h2 className="mb-4 flex items-center gap-2 text-base font-semibold"><Icon name="gauge" size={16} className="text-accent" />学习参数</h2>
      <div className="space-y-4">
        <Field label="每批候选数" htmlFor="candidateCount" hint="每个节点右侧一次列出几个下一站关键词。范围 3–8，默认 5 = 下钻 2 + 横向 2 + 随机 1">
          <Select id="candidateCount" value={settings.candidateCount} onChange={(e) => set({ candidateCount: Number(e.target.value) })}>
            {[3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n}</option>)}
          </Select>
        </Field>
        <Field label="小测量最多题数" htmlFor="quizMax" hint="入口自适应小测的题量上限（不是固定题数）。范围 3–20，默认 8；够了会提前结束">
          <Select id="quizMax" value={settings.quizMaxQuestions} onChange={(e) => set({ quizMaxQuestions: Number(e.target.value) })}>
            {[3, 4, 5, 6, 7, 8, 9, 10, 12, 16, 20].map((n) => <option key={n} value={n}>{n}</option>)}
          </Select>
        </Field>
        <Field label="方向细分深度上限" htmlFor="maxDepth" hint="入口第 1 步能往下点几层方向，例如 计算机 › 人工智能 › 机器学习。1–4，默认 3">
          <Select id="maxDepth" value={settings.directionMaxDepth} onChange={(e) => set({ directionMaxDepth: Number(e.target.value) })}>
            {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} 层</option>)}
          </Select>
        </Field>
        <Field label="主题" htmlFor="theme" hint="只改观感，不改任何数据；切换立即生效，刷新后保留">
          <Select id="theme" value={settings.theme} onChange={(e) => set({ theme: e.target.value as Theme })}>
            {/* 名字要对着真实像素取：亮色是米黄纸 + 橄榄墨字，暗色是深苔绿 + 米黄字，
                 既不是「纸白」也不是「墨黑」（用户 m10350「主题名称现在不符合了」）。
                 枚举值 light/dark 不动——导出文件与旧存档里存的是它，改的只是显示名。 */}
            <option value="light">暖纸（米黄纸底 · 橄榄墨字）</option>
            <option value="dark">夜营（深苔绿底 · 米黄字）</option>
          </Select>
        </Field>

        <div className="flex items-start justify-between gap-3 rounded-md border border-line bg-sunken/40 px-3 py-2.5">
          <div className="min-w-0">
            <p className="text-sm font-medium text-ink">入口显示「定向直达」</p>
            <p className="mt-0.5 text-xs text-muted">关掉就只按向导学（入口不再显示定向直达卡片与「直接学这个方向」按钮）。</p>
          </div>
          <Toggle
            id="entryDirectEnabled"
            checked={settings.entryDirectEnabled}
            onChange={(value) => set({ entryDirectEnabled: value })}
            label="入口显示定向直达"
          />
        </div>

        <details className="rounded-md border border-line bg-sunken/50 px-3 py-2.5">
          <summary className="cursor-pointer select-none text-sm font-medium text-ink-soft marker:text-accent">
            高级参数（置信度算法 · Elo 系数 · token 预算）
          </summary>
          <div className="mt-3 space-y-4">
            <Field label="置信度算法" htmlFor="confidenceMode" hint="怎么从答题估计你的掌握程度：Elo 答一题更新一次（默认），BKT 用答对率推掌握概率">
              <Select id="confidenceMode" value={settings.confidenceMode} onChange={(e) => set({ confidenceMode: e.target.value as Settings['confidenceMode'] })}>
                <option value="elo">Elo 在线校准</option>
                <option value="bkt">BKT 贝叶斯追踪</option>
              </Select>
            </Field>
            <Field label="Elo 能力系数 K" htmlFor="eloK" hint="用户能力一次更新走多远。默认 32；越小越稳、越大越灵敏。1–128">
              <TextInput id="eloK" type="number" min={1} max={128} step={1} value={settings.eloK} onChange={(e) => numberSetter('eloK')(e.target.value)} />
            </Field>
            <Field label="Elo 题目系数 K_item" htmlFor="eloKItem" hint="题目难度一次更新走多远。默认 16；1–64">
              <TextInput id="eloKItem" type="number" min={1} max={64} step={1} value={settings.eloKItem} onChange={(e) => numberSetter('eloKItem')(e.target.value)} />
            </Field>
            <Field label="token 预算" htmlFor="tokenBudget" hint="只作记账参考，到量不拦截（用户 m07597：不做预算告警）。默认 200000">
              <TextInput id="tokenBudget" type="number" min={1} step={10000} value={settings.tokenBudget} onChange={(e) => numberSetter('tokenBudget')(e.target.value)} />
            </Field>
          </div>
        </details>

        {error ? <p className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">{error}</p> : null}
      </div>
    </Card>
  );
}
