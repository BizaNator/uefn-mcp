// Stock Unreal Editor Python bridge for Mutable. Graph operations use the graph schema;
// instance update and baking also depend on version-specific Mutable editor headers.
#pragma once

#include "CoreMinimal.h"
#include "Kismet/BlueprintFunctionLibrary.h"
#include "Engine/DataTable.h"
#include "MutableGraphLibrary.generated.h"

class UEdGraph;
class UEdGraphNode;
class USkeletalMesh;
class UCustomizableObjectInstance;

/** Row struct for the Table-node test: one garment option per row (new options = new rows, no graph edit). */
USTRUCT(BlueprintType)
struct FMutableLabGarmentRow : public FTableRowBase
{
	GENERATED_BODY()

	/** Mutable's Table node derives the column's pins (LODs/sections/materials) from the STRUCT DEFAULT value of a
	 *  skeletal-mesh column (lab finding: with a null default the node exposes no pins at all). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab")
	TSoftObjectPtr<USkeletalMesh> Mesh;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab")
	FString Slot;
};

UCLASS()
class UMutableGraphLibrary : public UBlueprintFunctionLibrary
{
	GENERATED_BODY()

public:
	/** The CO's editor-only Source graph (UCustomizableObject::Source is private; read via reflection). */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static UEdGraph* GetSourceGraph(UObject* CustomizableObject);

	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static TArray<UEdGraphNode*> GetGraphNodes(UEdGraph* Graph);

	/** Spawns a node the way the graph editor's "new node" action does: NewObject, AddNode, CreateNewGuid,
	 *  PostPlacedNewNode, AllocateDefaultPins. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static UEdGraphNode* AddNode(UEdGraph* Graph, UClass* NodeClass, int32 X, int32 Y);

	/** Sets any UPROPERTY (also non-Edit ones such as MorphTargetName) from its text form, then fires
	 *  Pre/PostEditChange so Mutable nodes rebuild their pins; optionally ReconstructNode afterwards. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static FString SetNodePropertyText(UObject* Node, const FString& PropertyName, const FString& ValueText, bool bReconstruct);

	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static FString GetNodePropertyText(UObject* Node, const FString& PropertyName);

	/** Lists every UPROPERTY name of the node class with its C++ type (for discovery). */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static TArray<FString> ListNodeProperties(UObject* Node);

	/** One line per pin: "IN|OUT <tab> PinName <tab> FriendlyName <tab> Category <tab> SubCategory <tab> NumLinks <tab> Default <tab> Hidden" */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static TArray<FString> ListPins(UEdGraphNode* Node);

	/** Links an output pin of FromNode to an input pin of ToNode through the graph schema (same checks as a drag in the UI).
	 *  Pin lookup: exact PinName, then friendly/display name, case-insensitive. Returns "" on success, else the reason. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static FString LinkPins(UEdGraphNode* FromNode, const FString& FromPin, UEdGraphNode* ToNode, const FString& ToPin);

	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static FString SetPinDefaultValue(UEdGraphNode* Node, const FString& PinName, const FString& Value);

	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static void ReconstructNode(UEdGraphNode* Node);

	/** Copy/paste text form of nodes (what Ctrl+C produces in the CO editor). */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static FString ExportNodesToText(const TArray<UEdGraphNode*>& Nodes);

	/** Paste text into a graph (Ctrl+V equivalent, links inside the pasted set are preserved). Returns node count. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static int32 ImportNodesFromText(UEdGraph* Graph, const FString& Text);

	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static void MarkModified(UObject* Asset);

	/** JSON description of a skeletal mesh: render-data LODs (verts, sections, tris, UVs, vertex colours, influences),
	 *  imported-model LODs, morph targets, material slots, skeleton, physics asset, asset user data. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static FString DescribeSkeletalMesh(USkeletalMesh* Mesh);

	/** Headless-safe instance update: UpdateSkeletalMeshAsyncResult + pumps the Mutable system (MainTick), the core
	 *  ticker, the game-thread task graph and streaming until the callback fires or the timeout elapses. Returns JSON
	 *  {result, seconds, components:[{name, mesh:DescribeSkeletalMesh}]}. Python has no way to pump ticks in a commandlet. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static FString UpdateInstanceBlocking(UCustomizableObjectInstance* Instance, float TimeoutSeconds, bool bUseBakingUpdate);

	/** Pumps Mutable/ticker/task graph/streaming for the given time (for async APIs called from Python, e.g. Instance.bake). */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static void PumpMutable(float Seconds);

	/** Mutable 5.8 bakes skeletal meshes as UCustomizableObjectSkeletalMesh (a USkeletalMesh subclass in the
	 *  CustomizableObject runtime module, which UEFN does not have). StaticDuplicateObjectEx(DestClass=USkeletalMesh)
	 *  is refused by the engine ("Source and destination class sizes differ": 2488 vs 2432 bytes), but the subclass adds
	 *  no serialized data, so a runtime CoreRedirect makes a FRESH process load the baked package as a plain
	 *  USkeletalMesh; saving it then writes /Script/Engine.SkeletalMesh. Call before loading the package. */
	/** Plain-UE comparison: USkeletalMesh::RemoveMorphTargets(all names, rebuild) - what the Skeletal Mesh Editor's
	 *  "remove morph target" does. Returns number removed. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static int32 RemoveAllMorphTargets(USkeletalMesh* Mesh);

	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static bool AddClassRedirect(const FString& OldClassPath, const FString& NewClassPath);

	/** Synchronous bake of an ALREADY UPDATED instance through the editor module's exported
	 *  BakeCustomizableObjectInstance(Instance, Config, bIsUnattendedExecution=true, OutSavedPackages).
	 *  Returns JSON {ok, packages:[{package, prefix, resource, save_type}]}. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableGraph")
	static FString BakeInstanceBlocking(UCustomizableObjectInstance* Instance, const FString& OutputPath, const FString& BaseName,
		bool bGenerateConstantMaterialInstances, bool bExportAllResources);
};
