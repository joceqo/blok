import { shellText } from '../shell-i18n';
import type { ShellPage } from '@blok/sidebar';
import { useState } from 'react';
import { Button, Feedback, SectionAction, TextField } from '../components';
import { PageRow } from './page-row';
import { SidebarIcon } from './sidebar-icon';
import { Section } from './tree-section';
import { useTree } from './tree-context';
import './project-section.css';

interface ProjectFormProps {
  add(path: string): Promise<void> | void;
  close(): void;
}

const ProjectForm = ({ add, close }: ProjectFormProps) => {
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await add(path);
      close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
    }
  }
  return (
    <form
      data-blok-sidebar-project-form=""
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <TextField
        aria-label={shellText('Dossier du projet')}
        placeholder="~/…"
        value={path}
        disabled={busy}
        ref={(node) => node?.focus()}
        onChange={(e) => setPath(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.preventDefault();
          close();
        }}
      />
      <Button
        type="submit"
        disabled={busy}
      >
        {shellText('Relier')}
      </Button>
      {error && <Feedback kind="error">{error}</Feedback>}
    </form>
  );
};

/** Les pages reliées à un dossier de code. Elles s'ouvrent dans leur Atelier. */
export const ProjectSection = ({ projects }: { projects: ShellPage[] }) => {
  const { options, collapsed, toggleSection } = useTree();
  const [adding, setAdding] = useState(false);
  const add = options.onAddProject;
  return (
    <Section
      name="projects"
      label={shellText('Projets')}
      action={
        add && (
          <SectionAction
            label={shellText('Ajouter un projet')}
            onClick={() => {
              if (collapsed.has('projects')) toggleSection('projects');
              setAdding(true);
            }}
          >
            <SidebarIcon name="plus" />
          </SectionAction>
        )
      }
    >
      {projects.map((page) => (
        <PageRow
          key={page.id}
          page={page}
          shortcut
          onOpen={options.onOpenProject}
        />
      ))}
      {adding && add && (
        <ProjectForm
          add={add}
          close={() => setAdding(false)}
        />
      )}
      {!projects.length && !adding && (
        <p data-blok-sidebar-project-hint="">
          {shellText('Les dossiers de ~/Blok/projets apparaissent ici tout seuls.')}
        </p>
      )}
    </Section>
  );
};
