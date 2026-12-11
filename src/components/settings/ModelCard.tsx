import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Field, TextInput, Select, Toggle } from '@/components/ui/Field';
import { PROVIDER_PRESETS, getProviderPreset, applyProviderPreset } from '@/lib/providers';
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
      setTestState({ busy: false, message: 'mock 模式：无需真实连接，T1–T10 全部走确定性 fixtures。' + (result !== null ? '已刷出 ' + result.models.length + ' 个 mock 模型。' : '') });
      return;
    }
    setTestState({ busy: true, message: null });
    try {
      await llmGateway.run('T7', { termKey: '连接测试', label: '连接测试', context: '设置页连通性检查' });
      const result = await refreshModels();
      setTestState({ busy: false, message: '连接成功：真实模型已返回一次 T7 调用。' + (result !== null ? '已拉取 ' + result.models.length + ' 个可访问模型，点胶囊即可选用。' : '') + (proxyWasUsed() ? '（该端点不允许浏览器直连，已自动经本机同源代理转发）' : '') });
    } catch (caught) {
      setTestState({ busy: false, message: '连接失败：' + (caught instanceof Error ? caught.message : String(caught)) });
    }
  };

  return (
    <Card>
      <h2 className="mb-4 flex items-center gap-2 text-base font-semibold"><Icon name="settings" size={16} className="text-accent" />模型</h2>
      <div className="space-y-4">
        <Field label="厂商预设（OpenAI 兼容）" htmlFor="provider" hint={getProviderPreset(settings.provider).hint}>
          <Select id="provider" value={settings.provider} onChange={(e) => set(applyProviderPreset(e.target.value))}>
            {PROVIDER_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </Select>
        </Field>
        <Field label="Base URL" htmlFor="baseUrl" hint="任何 OpenAI 兼容端点皆可（/v1 + chat/completions 协议）；mock 下也可先预填">
          <TextInput id="baseUrl" value={settings.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })} />
        </Field>
        <Field label="API Key" htmlFor="apiKey" hint={settings.mockMode ? 'mock 模式不会用到密钥；可先填好，关掉 mock 即生效' : '仅存本机；明文输入有泄漏风险，导出永不含密钥'}>
          <div className="flex gap-2">
            <TextInput id="apiKey" type={showKey ? 'text' : 'password'} value={settings.apiKey} onChange={(e) => set({ apiKey: e.target.value })} placeholder="sk-…" className="flex-1" />
            <Button variant="secondary" size="md" onClick={() => setShowKey((v) => !v)} aria-label={showKey ? '隐藏密钥' : '显示密钥'} icon={<Icon name="eye" size={15} />} />
          </div>
        </Field>
        <Field label="Model" htmlFor="model" hint="填该厂商的模型 id；测试连接成功后会刷出可访问模型列表，点胶囊即选用">
          <TextInput id="model" value={settings.model} onChange={(e) => set({ model: e.target.value })} />
        </Field>
        {modelsState.list !== null ? (
          <div className="space-y-2 rounded-md bg-sunken px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-ink">可访问模型 {modelsState.list.length} 个{modelsState.mock ? '（mock 列表）' : ''}</p>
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
                    'capsule rounded-full border px-2.5 py-1 text-xs transition-colors duration-150',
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
        <div className="flex items-center justify-between rounded-md bg-sunken px-3 py-2.5">
          <div>
            <p className="text-sm font-medium text-ink">mock 模式</p>
            <p className="mt-0.5 text-xs text-muted">不连真模型，用确定性 fixtures 跑通全流程；不开 key 也能用</p>
          </div>
          <Toggle checked={settings.mockMode} onChange={(v) => set({ mockMode: v })} label="mock 模式" />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" size="sm" loading={testState.busy} icon={<Icon name="zap" size={14} />} onClick={() => void testConnection()}>
            测试连接
          </Button>
          <Button variant="ghost" size="sm" loading={modelsState.busy} icon={<Icon name="refresh" size={14} />} onClick={() => void refreshModels()}>
            刷新模型列表
          </Button>
          {testState.message ? <span className="max-w-full text-xs text-muted">{testState.message}</span> : null}
        </div>
        {error ? <p className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">{error}</p> : null}
        <div className="space-y-4 border-t border-line pt-4">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-ink"><Icon name="message" size={15} className="text-accent" />学习助手模型</h3>
            <p className="mt-1 text-xs text-muted">随身问答（Alt+Q）可以单独用一套模型。任一项留空＝沿用上面的主模型；问答只发往你自己配置的端点，无遥测。</p>
          </div>
          <Field label="助手厂商预设" htmlFor="assistantProvider" hint={settings.assistantProvider ? '已单独配置厂商；Base URL 与 Model 留空时仍继承主模型对应项' : '当前跟随主模型（' + settings.provider + '）'}>
            <Select id="assistantProvider" value={settings.assistantProvider} onChange={(e) => set({ assistantProvider: e.target.value })}>
              <option value="">跟随主模型</option>
              {PROVIDER_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </Select>
          </Field>
          <Field label="助手 Base URL" htmlFor="assistantBaseUrl" hint="留空＝沿用主模型 Base URL">
            <TextInput id="assistantBaseUrl" value={settings.assistantBaseUrl} onChange={(e) => set({ assistantBaseUrl: e.target.value })} placeholder={settings.baseUrl} />
          </Field>
          <Field label="助手 Model" htmlFor="assistantModel" hint={'留空＝沿用主模型（当前实际使用：' + (settings.assistantModel || settings.model) + '）'}>
            <TextInput id="assistantModel" value={settings.assistantModel} onChange={(e) => set({ assistantModel: e.target.value })} placeholder={settings.model} />
          </Field>
          <Field label="助手 API Key" htmlFor="assistantApiKey" hint="留空＝沿用主模型密钥；仅存本机，导出永不含这个密钥">
            <div className="flex gap-2">
              <TextInput id="assistantApiKey" type={showAssistantKey ? 'text' : 'password'} value={settings.assistantApiKey} onChange={(e) => set({ assistantApiKey: e.target.value })} placeholder="留空＝沿用主模型" className="flex-1" />
              <Button variant="secondary" size="md" onClick={() => setShowAssistantKey((v) => !v)} aria-label={showAssistantKey ? '隐藏助手密钥' : '显示助手密钥'} icon={<Icon name="eye" size={15} />} />
            </div>
          </Field>
          <div className="flex items-center justify-between rounded-md bg-sunken px-3 py-2.5">
            <div>
              <p className="text-sm font-medium text-ink">显示悬浮球</p>
              <p className="mt-0.5 text-xs text-muted">右下角常驻入口，可拖动记忆位置；Alt+Q 同样能开关问答窗</p>
            </div>
            <Toggle checked={settings.showAssistantBall} onChange={(v) => set({ showAssistantBall: v })} label="显示悬浮球" />
          </div>
        </div>
      </div>
    </Card>
  );
}
