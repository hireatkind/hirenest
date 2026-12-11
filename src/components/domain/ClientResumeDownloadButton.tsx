import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Eye } from 'lucide-react';
import { fetchClientResumeLink } from '../../api/submissions';
import { Button, Dialog } from '../ui/kit';
import { useToast } from '../ui/Toast';

export function ClientResumeDownloadButton({ submissionId, clientOrgId }: {
  submissionId: string;
  clientOrgId?: string | null;
}) {
  const [busy, setBusy] = useState<'view' | 'download' | null>(null);
  const [preview, setPreview] = useState<{ pdf: Blob | null; fileName: string } | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const pdf = preview?.pdf;
  const { toast } = useToast();

  useEffect(() => {
    if (!pdf) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(pdf);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [pdf]);

  const openResume = async (action: 'view' | 'download') => {
    if (!clientOrgId || busy) return;
    setBusy(action);
    try {
      const { url, fileName } = await fetchClientResumeLink(submissionId, clientOrgId, action === 'view');
      if (action === 'download') {
        const link = document.createElement('a');
        link.href = url;
        link.rel = 'noreferrer';
        document.body.append(link);
        link.click();
        link.remove();
      } else {
        const response = await fetch(url, { cache: 'no-store', credentials: 'omit' });
        if (!response.ok) throw new Error('The shared resume file could not be opened.');
        const file = await response.blob();
        const isPdf = await file.slice(0, 5).text() === '%PDF-';
        setPreview({
          pdf: isPdf ? new Blob([file], { type: 'application/pdf' }) : null,
          fileName,
        });
      }
    } catch (error) {
      toast({
        title: 'Resume unavailable',
        description: error instanceof Error ? error.message : 'Could not access the resume.',
        tone: 'error',
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => openResume('view')} loading={busy === 'view'} disabled={!clientOrgId || Boolean(busy)}>
          <Eye className="mr-1 h-3.5 w-3.5" />
          View resume
        </Button>
        <Button size="sm" variant="outline" onClick={() => openResume('download')} loading={busy === 'download'} disabled={!clientOrgId || Boolean(busy)}>
          <Download className="mr-1 h-3.5 w-3.5" />
          Download resume
        </Button>
      </div>
      {preview && createPortal(
        <Dialog open onClose={() => setPreview(null)} title="Resume preview" description={preview.fileName} maxWidth="max-w-[900px]">
          <div className="mb-3">
            <Button size="sm" variant="outline" onClick={() => openResume('download')} loading={busy === 'download'} disabled={Boolean(busy)}>
              Download resume
            </Button>
          </div>
          {preview.pdf
            ? previewUrl && <iframe src={previewUrl} title="Resume PDF preview" className="h-[68vh] w-full rounded border border-[var(--border)]" />
            : <p className="text-sm text-[var(--text-secondary)]">Download this Word document to open it.</p>}
        </Dialog>,
        document.body,
      )}
    </>
  );
}
