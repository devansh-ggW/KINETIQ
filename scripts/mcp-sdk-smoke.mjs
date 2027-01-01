import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const endpoint = process.env.KINETIQ_MCP_URL ?? 'http://127.0.0.1:3333/mcp';
const token = process.env.KINETIQ_AUTH_TOKEN;
if (!token || token.length < 32) throw new Error('Set KINETIQ_AUTH_TOKEN (at least 32 characters) before running the SDK smoke test.');
const client = new Client(
  { name: 'kinetiq-sdk-smoke', version: '0.1.0' },
  { versionNegotiation: { mode: 'auto' } },
);
const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});

try {
  await client.connect(transport);
  assert.equal(client.getProtocolEra(), 'modern', 'expected 2026-07-28 modern protocol era');

  const { tools } = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === 'kinetiq_ping'), 'kinetiq_ping was not listed');

  const ping = await client.callTool({
    name: 'kinetiq_ping',
    arguments: { message: 'official-sdk-smoke' },
  });
  assert.notEqual(ping.isError, true, 'kinetiq_ping returned an MCP tool error');
  assert.deepEqual(ping.structuredContent, {
    message: 'official-sdk-smoke',
    version: '0.1.0',
  });

  const { resources } = await client.listResources();
  assert.ok(resources.some((resource) => resource.uri === 'kinetiq://server/info'));
  const resource = await client.readResource({ uri: 'kinetiq://server/info' });
  assert.equal(resource.contents[0]?.mimeType, 'application/json');
  assert.deepEqual(JSON.parse(resource.contents[0]?.text ?? 'null'), {
    version: '0.1.0',
    features: ['mcp', 'skill-catalog'],
  });

  const { prompts } = await client.listPrompts();
  assert.ok(prompts.some((prompt) => prompt.name === 'connection_test'));
  const prompt = await client.getPrompt({ name: 'connection_test' });
  assert.match(prompt.messages[0]?.content?.text ?? '', /kinetiq_ping/);

  const skillList = await client.callTool({
    name: 'kinetiq_skills_list',
    arguments: { platform: 'roblox' },
  });
  assert.notEqual(skillList.isError, true);
  assert.equal(skillList.structuredContent.total, 2);

  const skillSearch = await client.callTool({
    name: 'kinetiq_skills_search',
    arguments: { query: 'server-authoritative state', platform: 'roblox' },
  });
  assert.notEqual(skillSearch.isError, true);
  assert.equal(skillSearch.structuredContent.skills[0].id, 'roblox-luau-engineering');
  assert.equal('instructions' in skillSearch.structuredContent.skills[0], false);

  const skill = await client.callTool({
    name: 'kinetiq_skill_get',
    arguments: { skillId: 'roblox-luau-engineering' },
  });
  assert.notEqual(skill.isError, true);
  assert.match(skill.structuredContent.instructions, /Required workflow/);

  const compatibility = await client.callTool({
    name: 'kinetiq_skill_check_compatibility',
    arguments: {
      skillId: 'roblox-debugging-diagnosis',
      platform: 'roblox',
      taskCategory: 'error-diagnosis',
      availableTools: ['Roblox_Studio', 'browse'],
    },
  });
  assert.notEqual(compatibility.isError, true);
  assert.equal(compatibility.structuredContent.compatible, true);

  console.log(JSON.stringify({
    endpoint,
    protocolEra: client.getProtocolEra(),
    tools: tools.map((tool) => tool.name),
    resource: 'kinetiq://server/info',
    prompt: 'connection_test',
    skillIds: skillList.structuredContent.skills.map((skill) => skill.id),
    compatibility: compatibility.structuredContent.compatible,
    ping: ping.structuredContent,
    status: 'passed',
  }, null, 2));
} finally {
  await transport.terminateSession();
  await client.close();
}
