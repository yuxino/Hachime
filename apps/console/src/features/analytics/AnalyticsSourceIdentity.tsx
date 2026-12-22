import { Bot, Code2, GitBranch, Globe2, Link2, MessageCircle, MousePointer2, Search } from 'lucide-react';
import { describeReferrer } from './analytics-source';

export function SourceMark({ value, className = 'h-4 w-4' }: { value: string; className?: string }) {
  const source = describeReferrer(value);
  const Icon = source.label === 'GitHub' ? GitBranch : source.category === '搜索' ? Search : source.category === 'AI 助手' ? Bot : source.category === '开发社区' ? Code2 : source.category === '社交' ? MessageCircle : source.category === '站内' ? Link2 : source.category === '直接 / 未知' ? MousePointer2 : Globe2;
  return <Icon aria-hidden="true" className={className} />;
}
