import { useCallback, useEffect, useRef, useState } from 'react';
import { llmGateway, LlmError } from '@/services/llm/gateway';
import type { LlmTaskId } from '@/services/llm/tasks';
import type { TaskContracts } from '@/services/llm/contracts';

/**
 * 页面预览数据 hook：走 llmGateway（mockMode 下即确定性 fixtures），
 * 统一 loading / error / reload 三态，并让成本账本记到会话 token（明细在设置 → 成本）。
 * 这是「取展示数据」，不是测量/候选/导航业务引擎（那些属 M1–M3）。
 */
export function useTask<K extends LlmTaskId>(task: K, input: TaskContracts[K]['input'], key: string) {
  const inputRef = useRef(input);
  inputRef.current = input;
  const [data, setData] = useState<TaskContracts[K]['output'] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await llmGateway.run(task, inputRef.current);
      setData(result.output);
    } catch (caught) {
      setError(caught instanceof LlmError ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
    // key 由调用方控制（内容键 + 刷新序号），避免 input 对象身份变化导致重复请求
  }, [task, key]);

  useEffect(() => {
    void load();
  }, [load]);

  return { data, loading, error, reload: load };
}
