import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';

export function NotFoundPage() {
  const navigate = useNavigate();
  return (
    <div className="flex flex-col items-center justify-center py-20 text-center">
      <span className="mb-5 flex h-14 w-14 items-center justify-center rounded-full bg-sunken text-muted">
        <Icon name="compass" size={26} />
      </span>
      <h1 className="text-2xl font-semibold tracking-tight text-ink">页面不存在</h1>
      <Button variant="primary" className="mt-6" icon={<Icon name="arrow-left" size={15} />} onClick={() => navigate('/entry')}>
        返回入口
      </Button>
    </div>
  );
}
