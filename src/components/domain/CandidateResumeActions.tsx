import React, { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { fetchLatestCandidateResume, getResumeSignedUrl, uploadCandidateResume } from '../../api/candidates';
import { mapSupabaseError } from '../../lib/errors';
import { computeFileSha256, validateResumeFile } from '../../lib/hash';
import type { Candidate } from '../../types/db';
import { Button, Dialog } from '../ui/kit';
import { useToast } from '../ui/Toast';

export function CandidateResumeActions({
  candidate,
  onUploaded,
}: {
  candidate: Candidate;
  onUploaded: () => void;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const [opening, setOpening] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [viewer, setViewer] = useState<{ url: string; fileName: string; preview: boolean; pending: boolean } | null>(null);
  const queryKey = ['candidate_latest_resume', candidate.id];
  const latest = useQuery({
    queryKey,
    queryFn: () => fetchLatestCandidateResume(candidate.id),
  });
  const approvedPath = candidate.resume_path;
  const latestPath = latest.data?.storage_path;

  async function openResume(path: string) {
    const document = latest.data?.storage_path === path ? latest.data : null;
    const fileName = document?.file_name || path.split('/').pop() || 'Resume';
    const preview = /\.pdf$/i.test(fileName);
    setOpening(true);
    try {
      const url = await getResumeSignedUrl(path, preview ? undefined : fileName);
      setViewer({ url, fileName, preview, pending: document?.review_status === 'pending' });
    } catch (error) {
      toast({ title: 'Could not open resume', description: mapSupabaseError(error), tone: 'error' });
    } finally {
      setOpening(false);
    }
  }

  async function uploadResume(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    const error = validateResumeFile(file);
    if (error) {
      toast({ title: 'Invalid resume file', description: error, tone: 'error' });
      return;
    }
    setUploading(true);
    try {
      const hash = await computeFileSha256(file);
      await uploadCandidateResume(candidate.id, file, hash);
      await queryClient.invalidateQueries({ queryKey });
      onUploaded();
      toast({ title: 'Resume uploaded', tone: 'success' });
    } catch (error) {
      toast({ title: 'Resume upload failed', description: mapSupabaseError(error), tone: 'error' });
    } finally {
      setUploading(false);
    }
  }

  const resumePath = latestPath || approvedPath;
  return (
    <>
      {resumePath && (
        <Button size="sm" variant="outline" disabled={opening} onClick={() => void openResume(resumePath)}>
          View resume
        </Button>
      )}
      {approvedPath && latestPath && approvedPath !== latestPath && (
        <Button size="sm" variant="outline" disabled={opening} onClick={() => void openResume(approvedPath)}>
          View approved resume
        </Button>
      )}
      {latest.isError && (
        <Button size="sm" variant="outline" onClick={() => void latest.refetch()}>
          Retry loading uploads
        </Button>
      )}
      <Button size="sm" variant="outline" loading={uploading} onClick={() => fileInput.current?.click()}>
        <Upload strokeWidth={1.5} className="h-3.5 w-3.5" />
        {resumePath ? 'Replace resume' : 'Upload resume'}
      </Button>
      <input ref={fileInput} type="file" accept=".pdf,.doc,.docx" onChange={uploadResume} hidden />
      <Dialog
        open={Boolean(viewer)}
        onClose={() => setViewer(null)}
        title={`Resume for ${candidate.full_name}`}
        description={viewer?.pending ? 'Pending review' : undefined}
        maxWidth="max-w-[900px]"
      >
        {viewer && (
          <div className="space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="break-all">{viewer.fileName}</span>
              <a href={viewer.url} target="_blank" rel="noopener noreferrer" className="underline">
                {viewer.preview ? 'Open in new tab' : 'Download resume'}
              </a>
            </div>
            {viewer.preview && <iframe src={viewer.url} title="Resume preview" className="h-[65vh] w-full rounded-md" />}
          </div>
        )}
      </Dialog>
    </>
  );
}
