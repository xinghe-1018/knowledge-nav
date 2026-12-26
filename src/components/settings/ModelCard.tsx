import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Field, TextInput, Select, Toggle } from '@/components/ui/Field';
import { PROVIDER_PRESETS, applyProviderPreset } from '@/lib/providers';
import { getSettings } from '@/stores/settingsStore';
import { llmGateway } from '@/services/llm/gateway';
import { fetchModelList } from '@/services/llm/models';
import { proxyWasUsed } from '@/services/llm/transport';
import { useSettingsForm } from './useSettingsForm';

/**
 * 模型分组（M8.2）：厂商 / Base URL / 密钥 / 模型 / 可访问模型 / mock / 测试连接。
 * 逻辑与旧设置页「模型」卡逐行一致，只是从一整页里拆出来按 tab 显示。
 *
 * M9（随身问答助手）：底部「学习助手模型」子区块单独配助手厂商/端点/模型/密钥；留空即沿用主模型。
 */
export function ModelCard() {
  const { settings, set, error } = useSettingsForm();
  const [showKey, setShowKey] = useState(false);
  const [showAssistantKey, setShowAssistantKey] = useState(false);
  const [testState, setTestState] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });
  const [modelsState, setModelsState] = useState<{ busy: boolean; list: string[] | null; error: string | null; at: number | null; mock: boolean }>({ busy: false, list: null, error: null, at: null, mock: false });

  // 换厂商/端点/密钥后旧列表立即失效，避免拿别家的模型列表选本家的模型
  useEffect(() => {
    setModelsState({ busy: false, list: null, error: null, at: null, mock: false });
  }, [settings.provider, settings.baseUrl, settings.apiKey]);

  const refreshModels = async () => {
    setModelsState((prev) => ({ ...prev, busy: true, error: null }));
    try {
      const result = await fetchModelList(getSettings());
      setModelsState({ busy: false, list: result.models, error: null, at: result.fetchedAt, mock: result.mock });
      return result;
    } catch (caught) {
      setModelsState((prev) => ({ ...prev, busy: false, error: caught instanceof Error ? caught.message : String(caught) }));
      return null;
    }
  };

  const testConnection = async () => {
    if (settings.mockMode) {
      const result = await refreshModels();
      setTestState({ busy: false, message: '示例模式：不用真实连接。' + (result !== null ? '已准备好 ' + result.models.length + ' 个示例模型。' : '') });
      return;
    }
    setTestState({ busy: true, message: null });
    try {
      await llmGateway.run('T7', { termKey: '连接测试', label: '连接测试', context: '设置页连通性检查' });
      const result = await refreshModels();
      setTestState({ busy: false, message: '连接成功，模型已经回复。' + (result !== null ? '已拉取 ' + result.models.length + ' 个可访问模型，点一个就能选用。' : '') + (proxyWasUsed() ? '（该端点不允许浏览器直连，已自动经本机同源代理转发）' : '') });
    } catch (caught) {
      setTestState({ busy: false, message: '连接失败：' + (caught instanceof Error ? caught.message : String(caught)) });
    }
  };

  return (
    <Card>
      <h2 className="mb-4 flex items-center gap-2 text-base font-semibold"><Icon name="settings" size={16} className="text-accent" />模型</h2>
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-4 rounded-md border border-line bg-sunken px-3 py-3">
          <div>
            <p className="text-sm font-semibold text-ink">先用示例试试</p>
            <p className="mt-1 text-xs leading-relaxed text-muted">不填密钥、不联网，先用本地示例内容走一遍。想用自己的模型时，关掉右边的开关。</p>
          </div>
          <Toggle checked={settings.mockMode} onChange={(v) => set({ mockMode: v })} label="先用示例试试" />
        </div>

        {!settings.mockMode ? (
          <section aria-labelledby="own-model-title" className="space-y-4 border-t border-line pt-4">
            <div>
              <h3 id="own-model-title" className="text-sm font-semibold text-ink">连接自己的模型</h3>
              <p className="mt-1 text-xs leading-relaxed text-muted">按服务商的说明填这四项。密钥只保存在这台设备上。</p>
            </div>
            <Field label="厂商预设（OpenAI 兼容）" htmlFor="provider">
              <Select id="provider" value={settings.provider} onChange={(e) => set(applyProviderPreset(e.target.value))}>
                {PROVIDER_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </Select>
            </Field>
            <Field label="Base URL" htmlFor="baseUrl">
              <TextInput id="baseUrl" value={settings.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })} />
            </Field>
            <Field label="API Key" htmlFor="apiKey">
              <div className="flex gap-2">
                <TextInput id="apiKey" type={showKey ? 'text' : 'password'} value={settings.apiKey} onChange={(e) => set({ apiKey: e.target.value })} placeholder="sk-…" className="flex-1" />
                <Button variant="secondary" size="md" onClick={() => setShowKey((v) => !v)} aria-label={showKey ? '隐藏密钥' : '显示密钥'} icon={<Icon name="eye" size={15} />} />
              </div>
            </Field>
            <Field label="Model" htmlFor="model">
              <TextInput id="model" value={settings.model} onChange={(e) => set({ model: e.target.value })} />
            </Field>
          </section>
        ) : null}

        {error ? <p className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">{error}</p> : null}

        <details className="rounded-md border border-line bg-sunken/40">
          <summary className="cursor-pointer px-3 py-2.5 text-sm font-medium text-ink-soft">高级设置：测试连接、模型列表与学习助手</summary>
          <div className="space-y-4 border-t border-line px-3 pb-3 pt-3">
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="secondary" size="sm" loading={testState.busy} icon={<Icon name="zap" size={14} />} onClick={() => void testConnection()}>
                测试连接
              </Button>
              <Button variant="ghost" size="sm" loading={modelsState.busy} icon={<Icon name="refresh" size={14} />} onClick={() => void refreshModels()}>
                刷新模型列表
              </Button>
              {testState.message ? <span className="max-w-full text-xs text-muted">{testState.message}</span> : null}
            </div>
            {modelsState.list !== null ? (
              <div className="space-y-2 rounded-md bg-surface px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-ink">{modelsState.mock ? '示例' : '可访问'}模型 {modelsState.list.length} 个</p>
                </div>
                <div className="flex flex-wrap gap-1.5" role="listbox" aria-label="可访问模型列表">
                  {modelsState.list.map((id) => (
                    <button
                      key={id}
                      type="button"
                      role="option"
                      aria-selected={id === settings.model}
                      onClick={() => set({ model: id })}
                      className={[
                        'capsule rounded-full border px-2.5 py-1 text-xs transition-colors duration-[var(--motion-fast)] ease-out',
                        id === settings.model ? 'border-accent bg-accent/10 font-medium text-accent' : 'border-line bg-surface text-ink-soft hover:border-line-strong',
                      ].join(' ')}
                    >
                      {id}
                    </button>
                  ))}
                </div>
                {modelsState.at !== null ? <p className="text-[11px] text-muted">拉取于 {new Date(modelsState.at).toLocaleTimeString()}</p> : null}
                {!modelsState.list.includes(settings.model) ? <p className="text-xs text-warning">当前 Model「{settings.model}」不在列表里：可能无权限或 id 有误。</p> : null}
              </div>
            ) : null}
            {modelsState.error !== null ? <p className="text-xs text-danger" role="alert">{modelsState.error}</p> : null}
            <div className="space-y-4 border-t border-line pt-4">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-ink"><Icon name="message" size={15} className="text-accent" />学习助手模型</h3>
              <Field label="助手厂商预设" htmlFor="assistantProvider">
                <Select id="assistantProvider" value={settings.assistantProvider} onChange={(e) => set({ assistantProvider: e.target.value })}>
                  <option value="">跟随主模型</option>
                  {PROVIDER_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </Select>
              </Field>
              <Field label="助手 Base URL" htmlFor="assistantBaseUrl">
                <TextInput id="assistantBaseUrl" value={settings.assistantBaseUrl} onChange={(e) => set({ assistantBaseUrl: e.target.value })} placeholder={settings.baseUrl} />
              </Field>
              <Field label="助手 Model" htmlFor="assistantModel">
                <TextInput id="assistantModel" value={settings.assistantModel} onChange={(e) => set({ assistantModel: e.target.value })} placeholder={settings.model} />
              </Field>
              <Field label="助手 API Key" htmlFor="assistantApiKey">
                <div className="flex gap-2">
                  <TextInput id="assistantApiKey" type={showAssistantKey ? 'text' : 'password'} value={settings.assistantApiKey} onChange={(e) => set({ assistantApiKey: e.target.value })} placeholder="留空＝沿用主模型" className="flex-1" />
                  <Button variant="secondary" size="md" onClick={() => setShowAssistantKey((v) => !v)} aria-label={showAssistantKey ? '隐藏助手密钥' : '显示助手密钥'} icon={<Icon name="eye" size={15} />} />
                </div>
              </Field>
              <div className="flex items-center justify-between rounded-md bg-surface px-3 py-2.5">
                <p className="text-sm font-medium text-ink">显示悬浮球</p>
                <Toggle checked={settings.showAssistantBall} onChange={(v) => set({ showAssistantBall: v })} label="显示悬浮球" />
              </div>
            </div>
          </div>
        </details>
      </div>
    </Card>
  );
}
