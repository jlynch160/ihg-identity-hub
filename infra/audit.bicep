// Adds the audit table to an EXISTING Log Analytics workspace and a data collection rule that the
// portal writes to through the Logs Ingestion API. Deploy into the workspace's resource group:
//   az deployment group create -g <rg> -f infra/audit.bicep -p workspaceName=<name> portalPrincipalId=<managed identity object id>
param workspaceName string
param location string = resourceGroup().location
@description('Object ID of the portal managed identity. It is given permission to write to this rule only.')
param portalPrincipalId string

var columns = [
  { name: 'TimeGenerated', type: 'datetime' }
  { name: 'EventId', type: 'string' }
  { name: 'UserObjectId', type: 'string' }
  { name: 'Operation', type: 'string' }
  { name: 'Outcome', type: 'string' }
  { name: 'CorrelationId', type: 'string' }
  { name: 'ApplicationId', type: 'string' }
  { name: 'Metadata', type: 'dynamic' }
]

resource workspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = {
  name: workspaceName
}

resource table 'Microsoft.OperationalInsights/workspaces/tables@2023-09-01' = {
  parent: workspace
  name: 'IdentityHubAudit_CL'
  properties: {
    schema: {
      name: 'IdentityHubAudit_CL'
      columns: columns
    }
  }
}

resource rule 'Microsoft.Insights/dataCollectionRules@2023-03-11' = {
  name: 'dcr-identity-hub-audit'
  location: location
  kind: 'Direct'
  properties: {
    streamDeclarations: {
      'Custom-IdentityHubAudit_CL': {
        columns: columns
      }
    }
    destinations: {
      logAnalytics: [
        {
          name: 'workspace'
          workspaceResourceId: workspace.id
        }
      ]
    }
    dataFlows: [
      {
        streams: ['Custom-IdentityHubAudit_CL']
        destinations: ['workspace']
        outputStream: 'Custom-IdentityHubAudit_CL'
      }
    ]
  }
  dependsOn: [table]
}

// Monitoring Metrics Publisher: the role that allows sending data to a data collection rule.
resource publisher 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: rule
  name: guid(rule.id, portalPrincipalId, 'publisher')
  properties: {
    principalId: portalPrincipalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '3913510d-42f4-4e42-8a64-420c390055eb')
  }
}

output LOGS_INGESTION_ENDPOINT string = rule.properties.endpoints.logsIngestion
output LOGS_DCR_IMMUTABLE_ID string = rule.properties.immutableId
output LOGS_STREAM_NAME string = 'Custom-IdentityHubAudit_CL'
