import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Chip } from '@/components/ui/Chip';
import { Icon } from '@/components/ui/Icon';
import { EmptyState } from '@/components/ui/StateViews';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { buildQuestionBank, type ErrorPoint } from '@/services/quizPortrait';
import { gradeChoiceItem } from '@/services/quizEngine';
import type { QuizItem } from '@/types';

interface PracticeState {
  picked?: string;
  verdict?: 'correct' | 'wrong';
  revealed: boolean;
}

/** 错题本（m01858）：本机保存的题免费重练；不写证据、不烧 token。 */
export function MistakesPage() {
  const navigate = useNavigate();
  const quizSessions = useCognitionStore((s) => s.quizSessions);
  const nodes = useCognitionStore((s) => s.nodes);
  const [tab, setTab] = useState<'errors' | 'all'>('errors');
  const [practice, setPractice] = useState<Record<string, PracticeState>>({});
  const mockMode = useSettingsStore((s) => s.mockMode);
  const bank = useMemo(() => buildQuestionBank(quizSessions, { mockMode }), [quizSessions, mockMode]);
  const labelOf = (key: string) => Object.values(nodes).find((n) => n.canonicalKey === key)?.label ?? key;

  const setState = (id: string, patch: Partial<PracticeState>) => {
    setPractice((prev) => ({ ...prev, [id]: { ...{ revealed: false }, ...prev[id], ...patch } }));
  };

  const pick = (item: QuizItem, option: string) => {
    const verdict = gradeChoiceItem(item, option) === 'correct' ? 'correct' : 'wrong';
    setState(item.id, { picked: option, verdict, revealed: true });
  };

  const list = tab === 'errors' ? bank.errors : bank.all;

  return (
    <div>
      <PageHeader
        eyebrow="复盘"
        title="错题本"
        subtitle={'本机已保存 ' + bank.all.length + ' 道题（测量会话持久化）；错题 ' + bank.errors.length + ' 道。在这里重练不烧 token、不写学习记录。'}
        actions={<Button variant="ghost" icon={<Icon name="signpost" size={15} />} onClick={() => navigate('/entry')}>回入口</Button>}
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <Chip selected={tab === 'errors'} icon={<Icon name="alert" size={14} />} onClick={() => setTab('errors')}>错题 {bank.errors.length}</Chip>
        <Chip selected={tab === 'all'} icon={<Icon name="chest" size={14} />} onClick={() => setTab('all')}>全部题库 {bank.all.length}</Chip>
      </div>
      {list.length === 0 ? (
        <EmptyState
          icon="chest"
          title={tab === 'errors' ? '还没有错题' : '题库还是空的'}
          description="去入口测一轮，出过的题会自动存进本机；答错或标记不会的会进错题本。"
          action={<Button variant="primary" onClick={() => navigate('/entry')}>去测量</Button>}
        />
      ) : (
        <div className="kn-stagger space-y-4">
          {list.map((entry) => {
            const item: QuizItem | undefined = 'item' in entry ? entry.item : findItem(bank.all, entry.itemId);
            if (item === undefined) return null;
            const point = 'verdict' in entry ? (entry as ErrorPoint) : undefined;
            const state = practice[item.id] ?? { revealed: false };
            const answered = item.result !== undefined;
            return (
              <Card key={item.id + entry.sessionId} className="peel-in">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <Badge tone="accent">{item.type === 'mcq' ? '单选' : item.type === 'true-false' ? '判断' : '简答'}</Badge>
                  <Badge tone="neutral">难度 {item.difficulty}</Badge>
                  {point ? (
                    <Badge tone={point.kind === 'dont-know' ? 'warning' : 'danger'} icon={<Icon name="alert" size={12} />}>
                      {point.kind === 'dont-know' ? '标记不会' : point.verdict === 'partial' ? '半对' : '答错'}
                    </Badge>
                  ) : answered ? (
                    <Badge tone={item.result?.verdict === 'correct' ? 'success' : 'warning'}>{item.result?.verdict === 'correct' ? '答对' : '答错'}</Badge>
                  ) : item.skipped === true ? (
                    <Badge tone="outline">跳过</Badge>
                  ) : null}
                  <span className="ml-auto text-xs text-muted">{labelOf(item.targetCanonicalKey)}</span>
                </div>
                <p className="text-[15px] font-medium leading-7 text-ink">{item.prompt}</p>
                {item.type === 'short' ? (
                  <div className="mt-3">
                    <Button size="sm" variant="secondary" onClick={() => setState(item.id, { revealed: !state.revealed })}>
                      {state.revealed ? '收起参考答案' : '看参考答案'}
                    </Button>
                    {state.revealed ? <p className="mt-2 rounded-md bg-sunken px-3 py-2 text-sm text-ink-soft">{item.answer}</p> : null}
                  </div>
                ) : (
                  <div className="mt-3 grid gap-2">
                    {(item.options ?? []).map((opt, i) => {
                      const isPicked = state.picked === opt;
                      const isCorrect = state.revealed && opt === item.answer;
                      const isWrongPick = state.revealed && isPicked && opt !== item.answer;
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => pick(item, opt)}
                          className={[
                            'flex items-center gap-3 rounded-xl border-2 px-4 py-2.5 text-left text-sm pressable',
                            isCorrect ? 'border-success bg-success-soft text-ink'
                              : isWrongPick ? 'border-danger bg-danger-soft text-ink'
                              : 'border-line bg-surface text-ink-soft hover:border-line-strong',
                          ].join(' ')}
                        >
                          <span className="font-mono text-xs font-bold text-muted">{item.type === 'true-false' ? (i === 0 ? '✓' : '✗') : String.fromCharCode(65 + i)}</span>
                          <span className="flex-1">{opt}</span>
                          {isCorrect ? <Icon name="check" size={15} className="text-success" /> : null}
                          {isWrongPick ? <Icon name="x" size={15} className="text-danger" /> : null}
                        </button>
                      );
                    })}
                  </div>
                )}
                {state.verdict !== undefined ? (
                  <p className="mt-2 text-xs font-bold">
                    <Badge tone={state.verdict === 'correct' ? 'success' : 'danger'}>{state.verdict === 'correct' ? '重练答对' : '重练仍错'}</Badge>
                  </p>
                ) : null}
                {state.revealed || point !== undefined ? (
                  <div className="mt-3 rounded-xl border-2 border-dashed border-line bg-sunken px-3 py-2 text-xs leading-5 text-ink-soft">
                    <p className="font-bold text-ink">解析</p>
                    <p className="mt-1">{item.explanation}</p>
                    {point ? <p className="mt-1 text-muted">当时你的答案：{point.kind === 'dont-know' ? '标记不会' : point.userAnswer} · 正确：{point.correctAnswer}</p> : null}
                  </div>
                ) : (
                  <Button size="sm" variant="ghost" className="mt-2" onClick={() => setState(item.id, { revealed: true })}>看解析</Button>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

function findItem(all: Array<{ sessionId: string; item: QuizItem }>, itemId: string): QuizItem | undefined {
  return all.find((entry) => entry.item.id === itemId)?.item;
}
