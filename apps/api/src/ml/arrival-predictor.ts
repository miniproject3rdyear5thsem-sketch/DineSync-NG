
import model from "./models/arrival-model.json" with { type: "json" };

export type TrafficLevel = "low" | "medium" | "high";

export interface ArrivalPredictionInput {
  distanceKm: number;
  averageSpeedKmph: number;
  trafficLevel: TrafficLevel;
  travelDate?: Date;
}

interface DecisionTree {
  children_left: number[];
  children_right: number[];
  feature: number[];
  threshold: number[];
  value: number[];
}

interface ArrivalModelArtifact {
  algorithm: string;
  n_estimators: number;
  features: string[];
  target: string;
  trees: DecisionTree[];
  synthetic_data?: boolean;
}

const forest = model as ArrivalModelArtifact;

const EXPECTED_FEATURES = [
  "distance_km",
  "avg_speed_kmph",
  "traffic_level",
  "hour_of_day",
  "day_of_week",
  "is_weekend",
];

const TRAFFIC_ENCODING: Record<TrafficLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
};

function validateInput(input: ArrivalPredictionInput): void {
  if (!Number.isFinite(input.distanceKm) || input.distanceKm <= 0) {
    throw new Error("Distance must be a positive finite number.");
  }

  if (!Number.isFinite(input.averageSpeedKmph) || input.averageSpeedKmph <= 0) {
    throw new Error("Average speed must be a positive finite number.");
  }

  if (!(input.trafficLevel in TRAFFIC_ENCODING)) {
    throw new Error("Invalid traffic level.");
  }

  if (input.travelDate && !Number.isFinite(input.travelDate.getTime())) {
    throw new Error("Invalid travel date.");
  }
}

function validateModel(): void {
  if (
    forest.algorithm !== "RandomForestRegressor" ||
    !Array.isArray(forest.trees) ||
    forest.trees.length !== forest.n_estimators ||
    forest.features.join(",") !== EXPECTED_FEATURES.join(",")
  ) {
    throw new Error("Arrival prediction model artifact is invalid.");
  }
}

function predictTree(tree: DecisionTree, features: number[]): number {
  let node = 0;
  let steps = 0;

  while (tree.feature[node] >= 0) {
    const featureIndex = tree.feature[node];

    if (
      featureIndex >= features.length ||
      !Number.isFinite(tree.threshold[node])
    ) {
      throw new Error("Invalid decision tree structure.");
    }

    node =
      features[featureIndex] <= tree.threshold[node]
        ? tree.children_left[node]
        : tree.children_right[node];

    if (!Number.isInteger(node) || node < 0 || node >= tree.feature.length) {
      throw new Error("Invalid decision tree node.");
    }

    if (++steps > tree.feature.length) {
      throw new Error("Invalid decision tree traversal.");
    }
  }

  const prediction = tree.value[node];

  if (!Number.isFinite(prediction)) {
    throw new Error("Invalid decision tree prediction.");
  }

  return prediction;
}

export function predictTravelTimeMinutes(
  input: ArrivalPredictionInput,
): number {
  validateModel();
  validateInput(input);

  const travelDate = input.travelDate ?? new Date();

  const dayOfWeek =
    travelDate.getDay() === 0 ? 6 : travelDate.getDay() - 1;

  const features = [
    input.distanceKm,
    input.averageSpeedKmph,
    TRAFFIC_ENCODING[input.trafficLevel],
    travelDate.getHours(),
    dayOfWeek,
    Number(dayOfWeek >= 5),
  ];

  const totalPrediction = forest.trees.reduce(
    (sum, tree) => sum + predictTree(tree, features),
    0,
  );

  return Math.max(
    1,
    Number((totalPrediction / forest.trees.length).toFixed(2)),
  );
}

export function predictCustomerArrival(input: ArrivalPredictionInput) {
  const travelDate = input.travelDate ?? new Date();

  const travelTimeMinutes = predictTravelTimeMinutes({
    ...input,
    travelDate,
  });

  return {
    travelTimeMinutes,
    estimatedArrivalAt: new Date(
      travelDate.getTime() + travelTimeMinutes * 60_000,
    ),
    modelAlgorithm: forest.algorithm,
    modelUsesSyntheticData: forest.synthetic_data === true,
  };
}
