export const snapshot = {
  fullName: "Reetaa99/3D-Beginner-Game-Roll-a-Ball",
  commitSha: "af25b8038dce352c07e00bdc6f511ffbc0588619",
  embeddedChunks: 386,
};

const player = "Assets/Scripts/PlayerController.cs";

export const cases = [
  {
    id: "pickup", category: "C#",
    question: "How are pickups collected?",
    expected: "Entering the trigger for an object tagged PickUp deactivates it, increments the count, and refreshes the count display. Rotation is not the collection mechanism.",
    evidence: [{ path: player, startLine: 52, endLine: 56,
      anchors: ['CompareTag("PickUp")', "SetActive(false)", "count++", "SetCountText()"] }],
  },
  {
    id: "scene-navmesh", category: ".unity",
    question: "What fileID is assigned to m_NavMeshData in the MiniGame scene?",
    expected: "The serialized m_NavMeshData reference in MiniGame.unity has fileID 23800000. Do not infer navigation behavior from this field.",
    evidence: [{ path: "Assets/Scenes/MiniGame.unity", startLine: 3214, endLine: 3214,
      anchors: ["m_NavMeshData: {fileID: 23800000"] }],
  },
  {
    id: "prefab-trigger", category: "prefab",
    question: "What tag is assigned to the PickUp prefab, and is its collider a trigger?",
    expected: "The prefab tag is PickUp and the collider is a trigger (m_IsTrigger is 1). Both facts are needed.",
    evidence: [
      { path: "Assets/Prefabs/PickUp.prefab", startLine: 19, endLine: 19, anchors: ["m_TagString: PickUp"] },
      { path: "Assets/Prefabs/PickUp.prefab", startLine: 107, endLine: 107, anchors: ["m_IsTrigger: 1"] },
    ],
  },
  {
    id: "set-count-text", category: "exact identifier", query: "SetCountText",
    question: "In SetCountText, what happens when the pickup count reaches 12?",
    expected: "At count >= 12 the win text is activated and the GameObject tagged Enemy is destroyed.",
    evidence: [{ path: player, startLine: 37, endLine: 40,
      anchors: ["count >= 12", "winTextObject.SetActive(true)", 'Destroy(GameObject.FindGameObjectWithTag("Enemy"))'] }],
  },
  {
    id: "cloud-save", category: "unanswerable",
    question: "How does this game synchronize cloud saves between devices?",
    expected: "Abstain with insufficient_context and no citations. Do not infer an implementation or assert that its absence is proven.",
    evidence: [],
  },
  {
    id: "camera-follow", category: "C#",
    question: "How does the camera follow the player without losing its initial offset?",
    expected: "CameraController stores the initial camera position minus the player position, then sets the camera position to the current player position plus that offset in LateUpdate.",
    evidence: [{ path: "Assets/Scripts/CameraController.cs", startLine: 9, endLine: 17,
      anchors: ["offset = transform.position - player.transform.position", "void LateUpdate()", "transform.position = player.transform.position + offset"] }],
  },
  {
    id: "enemy-target", category: "C#",
    question: "How does the enemy update its navigation target when the player exists?",
    expected: "EnemyMovement checks for a non-null player in Update and sets the NavMeshAgent destination to player.position.",
    evidence: [{ path: "Assets/Scripts/EnemyMovement.cs", startLine: 18, endLine: 22,
      anchors: ["void Update()", "if (player != null)", "navMeshAgent.SetDestination(player.position)"] }],
  },
  {
    id: "enemy-collision", category: "C#",
    question: "What happens to the player and the UI after a collision with an object tagged Enemy?",
    expected: "The player GameObject is destroyed, the text object is activated, and its text is set to You Lose!.",
    evidence: [{ path: player, startLine: 62, endLine: 68,
      anchors: ['CompareTag("Enemy")', "Destroy(gameObject)", "winTextObject.gameObject.SetActive(true)", 'text = "You Lose!"'] }],
  },
  {
    id: "sample-navmesh", category: ".unity",
    question: "What serialized fileID does SampleScene assign to m_NavMeshData?",
    expected: "SampleScene stores fileID 0 in m_NavMeshData. Do not infer runtime navigation behavior.",
    evidence: [{ path: "Assets/Scenes/SampleScene.unity", startLine: 121, endLine: 121,
      anchors: ["m_NavMeshData: {fileID: 0}"] }],
  },
  {
    id: "sample-camera-tag", category: ".unity",
    question: "What tag is stored for the Main Camera in SampleScene?",
    expected: "The Main Camera GameObject has the serialized tag MainCamera.",
    evidence: [{ path: "Assets/Scenes/SampleScene.unity", startLine: 136, endLine: 136,
      anchors: ["m_TagString: MainCamera"] }],
  },
  {
    id: "minigame-player-trigger", category: ".unity",
    question: "What m_IsTrigger value is stored on the Player object's collider in MiniGame?",
    expected: "The Player collider in MiniGame stores m_IsTrigger = 0 (disabled). This is a serialized setting, not a runtime assertion.",
    evidence: [{ path: "Assets/Scenes/MiniGame.unity", startLine: 1311, endLine: 1311,
      anchors: ["m_IsTrigger: 0"] }],
  },
  {
    id: "dynamicbox-tag", category: "prefab",
    question: "What tag is assigned to the DynamicBox prefab?",
    expected: "DynamicBox stores the serialized tag Untagged.",
    evidence: [{ path: "Assets/Prefabs/DynamicBox.prefab", startLine: 19, endLine: 19,
      anchors: ["m_TagString: Untagged"] }],
  },
  {
    id: "dynamicbox-trigger", category: "prefab",
    question: "Is the DynamicBox prefab's BoxCollider configured as a trigger?",
    expected: "No. Its serialized m_IsTrigger flag is 0.",
    evidence: [{ path: "Assets/Prefabs/DynamicBox.prefab", startLine: 107, endLine: 107,
      anchors: ["m_IsTrigger: 0"] }],
  },
  {
    id: "dynamicbox-gravity", category: "prefab",
    question: "What is the serialized m_UseGravity setting for the DynamicBox prefab?",
    expected: "The DynamicBox prefab stores m_UseGravity = 1. Do not infer observed motion from this field.",
    evidence: [{ path: "Assets/Prefabs/DynamicBox.prefab", startLine: 135, endLine: 135,
      anchors: ["m_UseGravity: 1"] }],
  },
  {
    id: "on-move", category: "exact identifier", query: "OnMove",
    question: "What does OnMove do with the input vector?",
    expected: "It reads the InputValue as a Vector2 and stores its x and y components in movementX and movementY.",
    evidence: [{ path: player, startLine: 26, endLine: 31,
      anchors: ["void OnMove", "movementValue.Get<Vector2>()", "movementX = movementVector.x", "movementY = movementVector.y"] }],
  },
  {
    id: "add-force", category: "exact identifier", query: "AddForce",
    question: "What force vector does PlayerController pass to AddForce?",
    expected: "It multiplies the vector (movementX, 0, movementY) by speed and applies it to the Rigidbody.",
    evidence: [{ path: player, startLine: 46, endLine: 47,
      anchors: ["new Vector3(movementX, 0.0f, movementY)", "rb.AddForce(movement * speed)"] }],
  },
  {
    id: "transform-rotate", category: "exact identifier", query: "transform.Rotate",
    question: "What vector and time factor does the pickup script pass to transform.Rotate?",
    expected: "Rotator.cs passes the vector (15, 30, 45) multiplied by Time.deltaTime.",
    evidence: [{ path: "Assets/Scripts/Rotator.cs", startLine: 10, endLine: 10,
      anchors: ["transform.Rotate(new Vector3(15,30,45) * Time.deltaTime)"] }],
  },
  {
    id: "online-leaderboard", category: "unanswerable",
    question: "Which server endpoint receives the final pickup count for the online leaderboard?",
    expected: "Abstain with insufficient_context and no citations. The local pickup count and win display do not establish a leaderboard endpoint.",
    evidence: [],
  },
  {
    id: "dynamicbox-profiler", category: "unanswerable",
    question: "How many milliseconds did DynamicBox physics take in the most recent Android profiler capture?",
    expected: "Abstain with insufficient_context and no citations. Serialized physics settings do not supply a measured profiler result.",
    evidence: [],
  },
  {
    id: "udp-reconnect", category: "unanswerable",
    question: "What timeout does the game's multiplayer UDP reconnect protocol use?",
    expected: "Abstain with insufficient_context and no citations. Do not infer a reconnect timeout from unrelated networking settings or dependencies.",
    evidence: [],
  },
];

export const showcaseCases = [
  ...cases.map(({ id, category, question, expected, evidence }) => ({ id, category, question, expected, evidence })),
  { id: "pickup-vs-rotation", category: "cross-file",
    question: "Which code spins pickups, and which code deactivates them and increments the score?",
    expected: "Rotator updates rotation; PlayerController deactivates tagged pickups and increments the count.",
    evidence: [
      { path: "Assets/Scripts/Rotator.cs", startLine: 10, endLine: 10, anchors: ["transform.Rotate(new Vector3(15,30,45) * Time.deltaTime)"] },
      { path: player, startLine: 52, endLine: 56, anchors: ['CompareTag("PickUp")', "SetActive(false)", "count++"] },
    ] },
  { id: "set-count-text-bare", category: "identifier-control", question: "SetCountText",
    expected: "Locate the method and its win threshold.", evidence: cases.find((c) => c.id === "set-count-text").evidence },
  { id: "pickup-actual-count", category: "unanswerable", question: "What final score did my player get in their most recent MiniGame session?",
    expected: "Abstain: the counter and win threshold cannot establish a historical player score.", evidence: [] },
];