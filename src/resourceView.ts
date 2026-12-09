import * as vscode from 'vscode';
import { LanguageClient } from 'vscode-languageclient/node';
import {
  ResourceDetailsResult,
  OrgInfo,
  StatusInfo,
  GuardrailStatus,
  RenderOptions,
  WorkspaceSummaryResult,
  renderResult,
  renderEmpty,
  renderLogin,
  renderLoginVerifying,
  renderTroubleshooting,
} from './resourceHtml';

export { ResourceDetailsResult, OrgInfo, GuardrailStatus } from './resourceHtml';

function isCopilotAvailable(): boolean {
  return vscode.extensions.getExtension('GitHub.copilot-chat') !== undefined;
}

const DEFAULT_STATUS: StatusInfo = {
  version: '',
  workspaceRoot: '',
  loggedIn: false,
  scanning: false,
  projectCount: 0,
  projectNames: [],
  resourceCount: 0,
  violationCount: 0,
  tagIssueCount: 0,
  configFound: false,
};

export class ResourceViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'infracost.resourceDetails';

  private view?: vscode.WebviewView;

  private pendingHtml?: string;

  private lastData?: ResourceDetailsResult;

  private client?: LanguageClient;

  private orgInfo?: OrgInfo;

  private guardrails: GuardrailStatus[] = [];

  private hasCompletedScan = false;

  private codiconUri?: string;

  private cspSource?: string;

  private fileIconUris: Record<string, string> = {};

  private readonly extensionUri: vscode.Uri;

  constructor(extensionUri: vscode.Uri) {
    this.extensionUri = extensionUri;
  }

  setClient(c: LanguageClient): void {
    this.client = c;
  }

  setOrgInfo(info: OrgInfo): void {
    this.orgInfo = info;
    if (this.lastData) {
      this.update(this.lastData);
    }
  }

  setGuardrails(guardrails: GuardrailStatus[]): void {
    this.guardrails = guardrails;
  }

  private get renderOpts(): RenderOptions {
    return {
      codiconUri: this.codiconUri,
      cspSource: this.cspSource,
      fileIconUris: this.fileIconUris,
      orgInfo: this.orgInfo,
      guardrails: this.guardrails,
      scanComplete: this.hasCompletedScan,
    };
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    // eslint-disable-next-line no-param-reassign
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, 'resources', 'codicons'),
        vscode.Uri.joinPath(this.extensionUri, 'resources', 'icons'),
      ],
    };
    const { webview } = webviewView;
    this.codiconUri = webview
      .asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'resources', 'codicons', 'codicon.css'))
      .toString();
    this.cspSource = webview.cspSource;
    const iconUri = (name: string) =>
      webview
        .asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'resources', 'icons', name))
        .toString();
    this.fileIconUris = {
      tf: iconUri('terraform.svg'),
      yaml: iconUri('yaml.svg'),
      yml: iconUri('yaml.svg'),
      json: iconUri('json.svg'),
      bicep: iconUri('bicep.svg'),
      bicepparam: iconUri('bicep.svg'),
    };
    if (this.pendingHtml) {
      this.view.webview.html = this.pendingHtml;
    } else {
      this.showTree();
    }
    this.pendingHtml = undefined;

    webviewView.webview.onDidReceiveMessage((msg) => {
      switch (msg.command) {
        case 'login':
          vscode.commands.executeCommand('infracost.login');
          break;
        case 'viewLogs':
          vscode.commands.executeCommand('infracost.showOutputChannel');
          break;
        case 'back':
          this.lastData = { scanning: false };
          this.fetchAndRenderTree();
          break;
        case 'troubleshoot':
          this.showTroubleshooting();
          break;
        case 'settings':
          vscode.commands.executeCommand(
            'workbench.action.openSettings',
            '@ext:Infracost.infracost',
          );
          break;
        case 'restartClient':
          vscode.commands.executeCommand('infracost.restartClient');
          break;
        case 'restartLsp':
          vscode.commands.executeCommand('infracost.restartLsp');
          break;
        case 'generateBundle':
          vscode.commands.executeCommand('infracost.generateBundle');
          break;
        case 'openResourceLocation': {
          if (!msg.uri) {
            break;
          }
          vscode.commands.executeCommand(
            'infracost.openResourceLocation',
            msg.uri,
            msg.line,
            msg.address,
          );
          break;
        }
        case 'showResourceDetails': {
          if (!msg.uri) {
            break;
          }
          vscode.commands.executeCommand(
            'infracost.showResourceDetails',
            msg.uri,
            msg.line,
            msg.address,
          );
          break;
        }
        case 'revealResource': {
          if (!msg.uri) {
            break;
          }
          vscode.commands.executeCommand(
            'infracost.revealResource',
            msg.uri,
            msg.line,
            msg.address,
          );
          break;
        }
        case 'fixWithCopilot':
          vscode.commands.executeCommand('workbench.action.chat.open', {
            query: msg.prompt,
            isPartialQuery: false,
          });
          break;
        case 'selectOrg':
          this.handleSelectOrg();
          break;
        case 'logout':
          vscode.commands.executeCommand('infracost.logout');
          break;
        default:
          break;
      }
    });
  }

  isShowingResourceDetails(): boolean {
    return Boolean(this.lastData?.resource);
  }

  markScanStarted(): void {
    this.hasCompletedScan = false;
    this.update({ scanning: true });
  }

  markScanComplete(): void {
    this.hasCompletedScan = true;
    if (this.lastData?.scanning) {
      this.lastData = { scanning: false };
    }
  }

  update(data: ResourceDetailsResult): void {
    this.lastData = data;
    if (!data.resource && !data.needsLogin && !data.scanning) {
      this.showTree();
      return;
    }
    this.setHtml(renderResult(data, isCopilotAvailable(), this.renderOpts));
  }

  refreshTree(): void {
    if (this.lastData?.resource || this.lastData?.needsLogin || this.lastData?.scanning) {
      return;
    }
    this.showTree();
  }

  showTree(): void {
    if (!this.client) {
      this.lastData = { scanning: false };
      this.setHtml(renderEmpty([], this.renderOpts));
      return;
    }

    if (!this.hasCompletedScan || this.lastData?.scanning) {
      this.update({ scanning: true });
      return;
    }

    this.lastData = { scanning: false };
    this.fetchAndRenderTree();
  }

  showLogin(): void {
    this.lastData = undefined;
    this.setHtml(renderLogin()); // no org footer — not logged in
  }

  showLoginVerifying(userCode: string): void {
    this.setHtml(renderLoginVerifying(userCode));
  }

  private showTroubleshooting(): void {
    if (!this.client) {
      this.setHtml(renderTroubleshooting({ ...DEFAULT_STATUS, version: 'unknown' }));
      return;
    }

    this.client
      .sendRequest<StatusInfo>('infracost/status')
      .then((status) => {
        this.setHtml(renderTroubleshooting(status, this.renderOpts));
      })
      .catch(() => {
        this.setHtml(
          renderTroubleshooting(
            { ...DEFAULT_STATUS, version: 'error fetching status' },
            this.renderOpts,
          ),
        );
      });
  }

  private fetchAndRenderTree(): void {
    if (!this.client) {
      this.setHtml(renderEmpty([], this.renderOpts));
      return;
    }

    if (!this.hasCompletedScan || this.lastData?.scanning) {
      this.update({ scanning: true });
      return;
    }

    this.client
      .sendRequest<WorkspaceSummaryResult>('infracost/workspaceSummary', {})
      .then((result) => {
        const files = result?.files ?? [];
        const tree = result?.tree ?? [];
        if (files.length > 0 || tree.length > 0) {
          this.setHtml(renderEmpty(files, this.renderOpts, tree));
          return;
        }

        this.client
          ?.sendRequest<StatusInfo>('infracost/status')
          .then((status) => {
            if (status.scanning) {
              this.markScanStarted();
              return;
            }
            this.setHtml(renderEmpty(files, this.renderOpts, tree));
          })
          .catch(() => {
            this.setHtml(renderEmpty(files, this.renderOpts, tree));
          });
      })
      .catch((err) => {
        this.client?.outputChannel.appendLine(`infracost/workspaceSummary: ${err}`);
        this.setHtml(renderEmpty([], this.renderOpts));
      });
  }

  async handleSelectOrg(): Promise<void> {
    const { client } = this;
    if (!client) {
      return;
    }

    let orgInfo: OrgInfo;
    try {
      orgInfo = await client.sendRequest<OrgInfo>('infracost/orgs', { refresh: true });
      this.setOrgInfo(orgInfo);
    } catch (err) {
      vscode.window.showErrorMessage(`Failed to refresh organizations: ${err}`);
      return;
    }

    if (orgInfo.organizations.length === 0) {
      vscode.window.showInformationMessage('No Infracost organizations found.');
      return;
    }

    const items = orgInfo.organizations.map((o) => ({
      label: o.name,
      description: o.slug,
      orgId: o.id,
    }));
    const qp = vscode.window.createQuickPick<(typeof items)[0]>();
    qp.items = items;
    qp.placeholder = 'Select organization';
    qp.title = 'Switch Infracost Organization';
    const current = items.find((i) => i.orgId === orgInfo.selectedOrgId);
    if (current) {
      qp.activeItems = [current];
    }
    let accepted = false;
    qp.onDidAccept(() => {
      accepted = true;
      const picked = qp.selectedItems[0];
      qp.dispose();
      if (!picked) {
        return;
      }
      client
        .sendRequest<OrgInfo>('infracost/selectOrg', { orgId: picked.orgId })
        .then((updated) => {
          this.setOrgInfo(updated);
          vscode.commands.executeCommand('infracost.restartLsp');
        })
        .catch((err) => {
          vscode.window.showErrorMessage(`Failed to switch organization: ${err}`);
        });
    });
    qp.onDidHide(() => {
      if (!accepted) {
        qp.dispose();
      }
    });
    qp.show();
  }

  private setHtml(html: string): void {
    if (this.view) {
      this.view.webview.html = html;
    } else {
      this.pendingHtml = html;
    }
  }
}
