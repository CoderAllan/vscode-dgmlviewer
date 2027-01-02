
var fs = require('fs');
import path = require('path');
import * as vscode from 'vscode';
import { Base64 } from 'js-base64';

import { Config, DgmlParser, FileSystemUtils } from '@src';
import { IDirectedGraph } from '@model';

export class DgmlViewer {

  private static readonly _name: string = 'dgmlViewer';
  private extensionContext: vscode.ExtensionContext;
  private config = new Config();
  private fsUtils = new FileSystemUtils();
  private directedGraph: IDirectedGraph | string | undefined;
  private zoom: number = 1.25;
  public static get commandName(): string { return DgmlViewer._name; }

  constructor(context: vscode.ExtensionContext) {
    this.extensionContext = context;
  }

  public execute(webview: vscode.Webview): void {

    webview.onDidReceiveMessage(
      message => {
        switch (message.command) {
          case 'saveAsPng': {
            this.saveAs(message.text, `${this.config.dgmlViewerSaveAsFilename}.png`);
            return;
          }
          case 'saveAsJpg': {
            this.saveAs(message.text, `${this.config.dgmlViewerSaveAsFilename}.jpg`);
            return;
          }
          case 'saveAsSvg': {
            this.saveAs(message.text, `${this.config.dgmlViewerSaveAsFilename}.svg`, true);
            return;
          }
          case 'saveAsJson': {
            this.saveAs(message.text, `${this.config.dgmlViewerSaveAsFilename}.json`, true);
            return;
          }
          case 'openFile': {
            const filename = message.text;
            if (this.fsUtils.fileExists(filename)) {
              var openPath = vscode.Uri.parse("file:///" + filename);
              vscode.workspace.openTextDocument(openPath).then(doc => {
                vscode.window.showTextDocument(doc);
              });
            }
            return;
          }
          case 'nodeCoordinateUpdate': {
            if (this.directedGraph !== undefined && typeof this.directedGraph !== 'string') {
              const node = this.directedGraph.nodes.find(node => node.id === message.text.nodeId);
              if (node !== undefined) {
                node.boundsX = message.text.position.x;
                node.boundsY = message.text.position.y;
                node.boundsWidth = message.text.width;
                node.boundsHeight = message.text.height;
                this.generateAndWriteJavascriptFile(() => { });
              }
            }
            return;
          }
          case 'zoom': {
            this.zoom = message.text;
            this.generateAndWriteJavascriptFile(() => { });
            return;
          }
        }
      },
      undefined,
      this.extensionContext.subscriptions
    );

    if (vscode.window.activeTextEditor !== undefined) {
      let doc = vscode.window.activeTextEditor.document;
      if (doc.fileName.toLowerCase().endsWith('.dgml')) {
        const dgmlParser = new DgmlParser();
        try{
        this.directedGraph = dgmlParser.parseDgmlFile(doc.fileName, this.config);
        }catch(ex){
            this.directedGraph = undefined;
        }
        if (this.directedGraph === undefined) {
            const errorMessage = typeof this.directedGraph === 'string' ? this.directedGraph : `The xml file ${doc.fileName} could not be parsed.<br>\nMake sure the dgml file is a valid xml file.`;
            let htmlContent = this.generateErrorMessageHtmlContent(webview, errorMessage);
            webview.html = htmlContent;
            return;
        }
        const outputJsFilename = DgmlViewer._name + '.js';
        let htmlContent = this.generateHtmlContent(webview, outputJsFilename);
        this.generateAndWriteJavascriptFile(() => {
          webview.html = htmlContent;
        });
      }
    }
  }

  private generateAndWriteJavascriptFile(callbackFunction: () => void) {
    if (this.directedGraph !== undefined && typeof this.directedGraph !== 'string' &&  this.directedGraph.nodes !== undefined) {
      const nodesJson = this.directedGraph.nodes
        .map(node => { return node.toJsString(); })
        .join(',\n');
      let edgesJson: string = '';
      if (this.directedGraph.edges !== undefined) {
        edgesJson = this.directedGraph.edges
          .map(edge => { return edge.toJsString(); })
          .filter(edge => edge !== '')
          .join(',\n');
      }
      const jsContent = this.generateJavascriptContent(nodesJson, edgesJson);
      const outputJsFilename = DgmlViewer._name + '.js';
      try {
        this.fsUtils.writeFile(this.extensionContext?.asAbsolutePath(path.join('.', outputJsFilename)), jsContent, callbackFunction);
      } catch (ex) {
        console.log('Dgml Viewer Exception:' + ex);
      }
    }
  }

  private generateJavascriptContent(nodesJson: string, edgesJson: string): string {
    const templateJsFilename = DgmlViewer._name + '_Template.js';
    let jsContent: string = fs.readFileSync(this.extensionContext?.asAbsolutePath(path.join('templates', templateJsFilename)), 'utf8');
    jsContent = jsContent.replace('\'shape\': \'round-rectangle\',', `'shape': '${this.config.nodeShape}',`);
    jsContent = jsContent.replace('const edgeArrowType = \'triangle\' // edge arrow to type', `const edgeArrowType = '${this.config.edgeArrowToType}' // edge arrow to type}`);
    jsContent = jsContent.replace('ctx.strokeStyle = \'blue\'; // graph selection guideline color', `ctx.strokeStyle = '${this.config.graphSelectionGuidelineColor}'; // graph selection guideline color`);
    jsContent = jsContent.replace('ctx.lineWidth = 1; // graph selection guideline width', `ctx.lineWidth = ${this.config.graphSelectionGuidelineWidth}; // graph selection guideline width`);
    jsContent = jsContent.replace('selectionCanvasContext.strokeStyle = \'red\';', `selectionCanvasContext.strokeStyle = '${this.config.graphSelectionColor}';`);
    jsContent = jsContent.replace('selectionCanvasContext.lineWidth = 2;', `selectionCanvasContext.lineWidth = ${this.config.graphSelectionWidth};`);
    jsContent = jsContent.replace("const defaultLayout = ''; // The graph layout from the dgml file itself", `const defaultLayout = '${this.config.defaultLayout}'; // The graph layout from the dgml file itself`);
    jsContent = jsContent.replace('const defaultZoom = 1.25;', `const defaultZoom = ${this.zoom};`);
    // Insert graph data last, without interpreting replacement patterns such as $$ in labels.
    return jsContent.replace(/var (node|edge)Elements = \[\];/g, (_, kind) =>
      `var ${kind}Elements = [${kind === 'node' ? nodesJson : edgesJson}];`);
  }

  private generateHtmlContent(webview: vscode.Webview, outputJsFilename: string): string {
    const templateHtmlFilename = DgmlViewer._name + '_Template.html';
    let htmlContent = fs.readFileSync(this.extensionContext?.asAbsolutePath(path.join('templates', templateHtmlFilename)), 'utf8');

    const javascriptIncludes = ['cytoscape.min.js', 'cytoscape-svg.js'];
    javascriptIncludes.forEach((includeFile) => {
      const includePath = vscode.Uri.joinPath(this.extensionContext.extensionUri, 'javascript', includeFile);
      const includeUri = webview.asWebviewUri(includePath);
      htmlContent = htmlContent.replace(includeFile, includeUri.toString());
    });

    const cssPath = vscode.Uri.joinPath(this.extensionContext.extensionUri, 'stylesheets', DgmlViewer._name + '.css');
    const cssUri = webview.asWebviewUri(cssPath);
    htmlContent = htmlContent.replace(DgmlViewer._name + '.css', cssUri.toString());

    const nonce = this.getNonce();
    htmlContent = htmlContent.replace('nonce-nonce', `nonce-${nonce}`);
    htmlContent = htmlContent.replace(/<script /g, `<script nonce="${nonce}" `);
    htmlContent = htmlContent.replace('cspSource', webview.cspSource);

    const jsPath = vscode.Uri.joinPath(this.extensionContext.extensionUri, outputJsFilename);
    const jsUri = webview.asWebviewUri(jsPath);
    htmlContent = htmlContent.replace(DgmlViewer._name + '.js', jsUri.toString());
    return htmlContent;
  }

  private generateErrorMessageHtmlContent(webview: vscode.Webview, errorMessage: string): string {
    const templateHtmlFilename = DgmlViewer._name + '_ErrorMessage_Template.html';
    let htmlContent = fs.readFileSync(this.extensionContext?.asAbsolutePath(path.join('templates', templateHtmlFilename)), 'utf8');
    htmlContent = htmlContent.replace("<!--ErrorMessage-->", errorMessage);

    const cssPath = vscode.Uri.joinPath(this.extensionContext.extensionUri, 'stylesheets', DgmlViewer._name + '.css');
    const cssUri = webview.asWebviewUri(cssPath);
    htmlContent = htmlContent.replace(DgmlViewer._name + '.css', cssUri.toString());

    return htmlContent;
  }

  private getNonce() {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
      text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
  }

  private saveAs(messageText: string, filename: string, asText: boolean = false) {
    const dataUrl = messageText.split(',');
    if (!asText && dataUrl.length === 0) {
      return;
    }
    var content;
    if (asText) {
      content = messageText;
    }
    else {
      content = Base64.toUint8Array(dataUrl[1]);
    }

    const workspaceDirectory = this.fsUtils.getWorkspaceFolder();
    const newFilePath = path.join(workspaceDirectory, filename);
    this.fsUtils.writeFile(newFilePath, content, () => { });

    vscode.window.showInformationMessage(`The file ${filename} has been created in the root of the workspace.`);
  }

}