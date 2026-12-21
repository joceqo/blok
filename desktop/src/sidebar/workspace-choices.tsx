import {useEffect, useState} from 'react';
import {CloudClient} from '../cloud/client';
import {TeamspaceIcon} from '../cloud/teamspace-icon';
import {shellText} from '../shell-i18n';
import { FooterIcon } from './footer-icon';
import {
  Avatar,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '../components';
import { workspaceKey, type WorkspaceRef, type RemoteWorkspace } from '../workspace-registry';

export interface FooterChoices {
  current: WorkspaceRef;
  groups: Map<string, RemoteWorkspace[]>;
  locals?: WorkspaceRef[];
  webAccount: RemoteWorkspace | null;
  offlineProfile: boolean;
  invite?: () => void;
  connect(): void;
  select(workspace: WorkspaceRef): void;
  /** Absent là où les espaces locaux ne sont pas là : rien à créer. */
  createLocal?(): void;
  createRemote(): void;
  logout(): void;
}

interface WorkspaceChoiceProps {
  workspace: WorkspaceRef;
  current: WorkspaceRef;
  select(workspace: WorkspaceRef): void;
}

const WorkspaceChoice = ({ workspace, current, select }: WorkspaceChoiceProps) => {
  const key = workspaceKey(workspace);
  const active = key === workspaceKey(current);
  const {name, icon: savedIcon} = active ? current : workspace;
  const [serverIcon, setServerIcon] = useState<string>();
  const server = workspace.kind === 'remote' && !workspace.embedded ? workspace.server : undefined;
  const workspaceId = workspace.kind === 'remote' ? workspace.workspaceId : undefined;

  useEffect(() => {
    if (active || !server || !workspaceId) return;
    const controller = new AbortController();
    const client = new CloudClient({origin:server});
    void client.workspace(workspaceId,controller.signal).then(result => {
      if (!controller.signal.aborted && result.id === workspace.id && typeof result.icon === 'string') {
        setServerIcon(result.icon);
      }
    }).catch(() => { /* Keep the remembered icon while the server is unavailable. */ });
    return () => controller.abort();
  }, [active, server, workspaceId, workspace.id]);

  const icon = active ? savedIcon : serverIcon ?? savedIcon;
  return (
    <DropdownMenuRadioItem
      value={key}
      aria-current={active ? 'true' : undefined}
      data-desktop-menu-workspace=""
      data-desktop-menu-item=""
      onClick={() => select(serverIcon === undefined ? workspace : {...workspace, icon:serverIcon})}
    >
      <Avatar
        data-desktop-workspace-avatar=""
        name={name}
        mark={icon ? <TeamspaceIcon value={icon} name={name}/> : undefined}
      />
      <span data-desktop-menu-workspace-name="">{name}</span>
      {active && (
        <span
          aria-hidden="true"
          data-desktop-menu-check=""
        >
          ✓
        </span>
      )}
    </DropdownMenuRadioItem>
  );
};

interface WorkspaceChoicesProps {
  choices: FooterChoices;
  allowCreation: boolean;
}

// Chaque groupe correspond à un compte. Les espaces locaux ont leur propre groupe sur cet appareil.
export const WorkspaceChoices = ({ choices, allowCreation }: WorkspaceChoicesProps) => {
  const { current, groups, locals, webAccount } = choices;
  const list = (workspaces: WorkspaceRef[]) =>
    workspaces.map((workspace) => (
      <WorkspaceChoice
        key={workspaceKey(workspace)}
        workspace={workspace}
        current={current}
        select={choices.select}
      />
    ));
  return (
    <>
      {choices.invite && (
        <DropdownMenuItem
          data-desktop-menu-item=""
          data-desktop-menu-invite=""
          onClick={choices.invite}
        >
          <FooterIcon name="people" />
          {shellText("Inviter des membres")}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem
        data-desktop-menu-item=""
        data-desktop-menu-connect=""
        onClick={choices.connect}
      >
        <FooterIcon name="profile" />
        {choices.offlineProfile ? shellText("Se connecter à un serveur distant") : shellText("Ajouter un compte")}
      </DropdownMenuItem>
      {Array.from(groups, ([email, workspaces]) => (
        <fieldset
          key={email}
          data-desktop-menu-group=""
          aria-label={email}
        >
          <div data-desktop-menu-group-label="">{email}</div>
          <DropdownMenuRadioGroup value={workspaceKey(current)}>
            {list(workspaces)}
          </DropdownMenuRadioGroup>
          {allowCreation &&
            webAccount &&
            workspaces.some((w) => workspaceKey(w) === workspaceKey(webAccount)) && (
              <DropdownMenuItem
                data-desktop-menu-new-workspace=""
                data-desktop-menu-item=""
                onClick={choices.createRemote}
              >
                <FooterIcon name="add" />
                {shellText("Nouvel espace")}
              </DropdownMenuItem>
            )}
        </fieldset>
      ))}
      {locals && (
        <fieldset
          data-desktop-menu-group=""
          aria-label={shellText("Sur cet appareil")}
        >
          <div data-desktop-menu-group-label="">{shellText("Sur cet appareil")}</div>
          <DropdownMenuRadioGroup value={workspaceKey(current)}>
            {list(locals)}
          </DropdownMenuRadioGroup>
          {choices.createLocal && (
            <DropdownMenuItem
              data-desktop-menu-new-workspace=""
              data-desktop-menu-item=""
              onClick={choices.createLocal}
            >
              <FooterIcon name="add" />
              {shellText("Créer un espace local")}
            </DropdownMenuItem>
          )}
        </fieldset>
      )}
      {webAccount && (
        <div data-desktop-menu-group="">
          <DropdownMenuItem
            data-desktop-menu-logout=""
            data-desktop-menu-item=""
            onClick={choices.logout}
          >
            {shellText("Se déconnecter")}
          </DropdownMenuItem>
        </div>
      )}
    </>
  );
};
