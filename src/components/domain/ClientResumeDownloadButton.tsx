import React, { useState } from 'react';
import { Download } from 'lucide-react';
import { fetchClientResumeDownload } from '../../api/submissions';
import { Button } from '../ui/kit';
import { useToast } from '../ui/Toast';

export function ClientResumeDownloadButton({ submissionId, clientOrgId }: {
  submissionId: string;
  clientOrgId?: string | null;
}) {
  const [downloading, setDownloading] = useState(false);
  const { toast } = useToast();

  const download = async () => {
    if (!clientOrgId || downloading) return;
    setDownloading(true);
    try {
      const url = await fetchClientResumeDownload(submissionId, clientOrgId);
      const link = document.createElement('a');
      link.href = url;
      link.rel = 'noreferrer';
      document.body.append(link);
      link.click();
      link.remove();
    } catch (error) {
      toast({
        title: 'Resume unavailable',
        description: error instanceof Error ? error.message : 'Could not download the resume.',
        tone: 'error',
      });
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Button size="sm" variant="outline" onClick={download} loading={downloading} disabled={!clientOrgId}>
      <Download className="mr-1 h-3.5 w-3.5" />
      Download resume
    </Button>
  );
}
