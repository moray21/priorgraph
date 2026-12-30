// 前提知識 DAG のノードを表す最小型
export interface KnowledgeNode {
  id: string;
  title: string;
  prerequisites: string[];
}

/**
 * 前提知識ノード配列から、トポロジカル順序の学習ルートID配列を算出する。
 * 循環依存が含まれる場合は例外を送出する。
 */
export function buildStudyOrder(nodes: KnowledgeNode[]): string[] {
  const nodeIds = new Set(nodes.map((node) => node.id));
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const node of nodes) {
    if (inDegree.has(node.id)) {
      throw new Error(`ノード ID が重複しています: ${node.id}`);
    }
    inDegree.set(node.id, 0);
    dependents.set(node.id, []);
  }

  for (const node of nodes) {
    for (const prereqId of node.prerequisites) {
      if (!nodeIds.has(prereqId)) {
        continue;
      }
      inDegree.set(node.id, (inDegree.get(node.id) ?? 0) + 1);
      dependents.get(prereqId)?.push(node.id);
    }
  }

  const queue: string[] = [];
  for (const [id, degree] of inDegree) {
    if (degree === 0) {
      queue.push(id);
    }
  }

  const orderedIds: string[] = [];
  while (queue.length > 0) {
    const currentId = queue.shift();
    if (currentId === undefined) {
      break;
    }
    orderedIds.push(currentId);

    for (const nextId of dependents.get(currentId) ?? []) {
      const nextDegree = (inDegree.get(nextId) ?? 0) - 1;
      inDegree.set(nextId, nextDegree);
      if (nextDegree === 0) {
        queue.push(nextId);
      }
    }
  }

  if (orderedIds.length !== nodes.length) {
    throw new Error("前提知識グラフに循環依存が含まれています。");
  }

  return orderedIds;
}
