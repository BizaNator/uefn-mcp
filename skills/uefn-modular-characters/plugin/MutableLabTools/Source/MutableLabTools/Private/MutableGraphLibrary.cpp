// Editor-only bridge. The bake path also uses engine-version-specific Mutable APIs.
#include "MutableGraphLibrary.h"

#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphNode.h"
#include "EdGraph/EdGraphPin.h"
#include "EdGraph/EdGraphSchema.h"
#include "EdGraphUtilities.h"
#include "Engine/SkeletalMesh.h"
#include "Engine/SkinnedAssetCommon.h"
#include "Animation/MorphTarget.h"
#include "Animation/Skeleton.h"
#include "PhysicsEngine/PhysicsAsset.h"
#include "Rendering/SkeletalMeshRenderData.h"
#include "Rendering/SkeletalMeshLODRenderData.h"
#include "Rendering/SkeletalMeshModel.h"
#include "Rendering/SkeletalMeshLODModel.h"
#include "Materials/MaterialInterface.h"
#include "Modules/ModuleManager.h"
#include "UObject/UnrealType.h"
#include "MuCO/CustomizableObjectInstance.h"
#include "MuCO/CustomizableObjectSystem.h"
#include "MuCO/CustomizableObjectSystemPrivate.h"
#include "MuCOE/CustomizableObjectInstanceBakingUtils.h"
#include "Containers/Ticker.h"
#include "Async/TaskGraphInterfaces.h"
#include "ContentStreaming.h"
#include "AssetCompilingManager.h"
#include "UObject/Package.h"
#include "UObject/CoreRedirects.h"
#include "AssetRegistry/AssetRegistryModule.h"
#include "Dom/JsonObject.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

IMPLEMENT_MODULE(FDefaultModuleImpl, MutableLabTools);

namespace
{
	UEdGraphPin* FindPinLoose(UEdGraphNode* Node, const FString& Name, EEdGraphPinDirection Dir)
	{
		if (!Node) return nullptr;
		for (UEdGraphPin* Pin : Node->Pins)
		{
			if (Pin && Pin->Direction == Dir && Pin->PinName.ToString().Equals(Name, ESearchCase::IgnoreCase)) return Pin;
		}
		for (UEdGraphPin* Pin : Node->Pins)
		{
			if (!Pin || Pin->Direction != Dir) continue;
			if (Pin->PinFriendlyName.ToString().Equals(Name, ESearchCase::IgnoreCase)) return Pin;
			if (Node->GetPinDisplayName(Pin).ToString().Equals(Name, ESearchCase::IgnoreCase)) return Pin;
		}
		return nullptr;
	}
}

UEdGraph* UMutableGraphLibrary::GetSourceGraph(UObject* CO)
{
	if (!CO) return nullptr;
	FObjectPropertyBase* Prop = FindFProperty<FObjectPropertyBase>(CO->GetClass(), TEXT("Source"));
	return Prop ? Cast<UEdGraph>(Prop->GetObjectPropertyValue_InContainer(CO)) : nullptr;
}

TArray<UEdGraphNode*> UMutableGraphLibrary::GetGraphNodes(UEdGraph* Graph)
{
	TArray<UEdGraphNode*> Out;
	if (Graph) { for (UEdGraphNode* N : Graph->Nodes) { if (N) Out.Add(N); } }
	return Out;
}

UEdGraphNode* UMutableGraphLibrary::AddNode(UEdGraph* Graph, UClass* NodeClass, int32 X, int32 Y)
{
	if (!Graph || !NodeClass || !NodeClass->IsChildOf(UEdGraphNode::StaticClass()) || NodeClass->HasAnyClassFlags(CLASS_Abstract)) return nullptr;
	Graph->Modify();
	UEdGraphNode* Node = NewObject<UEdGraphNode>(Graph, NodeClass, NAME_None, RF_Transactional);
	Graph->AddNode(Node, /*bUserAction*/ false, /*bSelectNewNode*/ false);
	Node->CreateNewGuid();
	Node->PostPlacedNewNode();
	Node->AllocateDefaultPins();
	Node->NodePosX = X;
	Node->NodePosY = Y;
	return Node;
}

FString UMutableGraphLibrary::SetNodePropertyText(UObject* Node, const FString& PropertyName, const FString& ValueText, bool bReconstruct)
{
	if (!Node) return TEXT("null node");
	FProperty* Prop = FindFProperty<FProperty>(Node->GetClass(), *PropertyName);
	if (!Prop) return FString::Printf(TEXT("no property '%s' on %s"), *PropertyName, *Node->GetClass()->GetName());
	Node->Modify();
	Node->PreEditChange(Prop);
	void* Addr = Prop->ContainerPtrToValuePtr<void>(Node);
	const TCHAR* Result = Prop->ImportText_Direct(*ValueText, Addr, Node, PPF_None);
	FPropertyChangedEvent Evt(Prop, EPropertyChangeType::ValueSet);
	Node->PostEditChangeProperty(Evt);
	if (bReconstruct) { if (UEdGraphNode* G = Cast<UEdGraphNode>(Node)) G->ReconstructNode(); }
	return Result ? FString() : FString::Printf(TEXT("ImportText failed for '%s' value '%s'"), *PropertyName, *ValueText);
}

FString UMutableGraphLibrary::GetNodePropertyText(UObject* Node, const FString& PropertyName)
{
	if (!Node) return TEXT("<null>");
	FProperty* Prop = FindFProperty<FProperty>(Node->GetClass(), *PropertyName);
	if (!Prop) return TEXT("<no such property>");
	FString Out;
	Prop->ExportTextItem_Direct(Out, Prop->ContainerPtrToValuePtr<void>(Node), nullptr, Node, PPF_None);
	return Out;
}

TArray<FString> UMutableGraphLibrary::ListNodeProperties(UObject* Node)
{
	TArray<FString> Out;
	if (!Node) return Out;
	for (TFieldIterator<FProperty> It(Node->GetClass()); It; ++It)
	{
		Out.Add(FString::Printf(TEXT("%s\t%s\t%s"), *It->GetName(), *It->GetCPPType(), *It->GetOwnerClass()->GetName()));
	}
	return Out;
}

TArray<FString> UMutableGraphLibrary::ListPins(UEdGraphNode* Node)
{
	TArray<FString> Out;
	if (!Node) return Out;
	for (UEdGraphPin* Pin : Node->Pins)
	{
		if (!Pin) continue;
		Out.Add(FString::Printf(TEXT("%s\t%s\t%s\t%s\t%s\t%d\t%s\t%d"),
			Pin->Direction == EGPD_Input ? TEXT("IN") : TEXT("OUT"),
			*Pin->PinName.ToString(), *Node->GetPinDisplayName(Pin).ToString(),
			*Pin->PinType.PinCategory.ToString(), *Pin->PinType.PinSubCategory.ToString(),
			Pin->LinkedTo.Num(), *Pin->DefaultValue, Pin->bHidden ? 1 : 0));
	}
	return Out;
}

FString UMutableGraphLibrary::LinkPins(UEdGraphNode* FromNode, const FString& FromPin, UEdGraphNode* ToNode, const FString& ToPin)
{
	UEdGraphPin* A = FindPinLoose(FromNode, FromPin, EGPD_Output);
	UEdGraphPin* B = FindPinLoose(ToNode, ToPin, EGPD_Input);
	if (!A) return FString::Printf(TEXT("output pin '%s' not found"), *FromPin);
	if (!B) return FString::Printf(TEXT("input pin '%s' not found"), *ToPin);
	const UEdGraphSchema* Schema = FromNode->GetGraph() ? FromNode->GetGraph()->GetSchema() : nullptr;
	if (!Schema) return TEXT("no schema");
	const FPinConnectionResponse Resp = Schema->CanCreateConnection(A, B);
	if (Resp.Response == CONNECT_RESPONSE_DISALLOW) return FString::Printf(TEXT("disallowed: %s"), *Resp.Message.ToString());
	if (!Schema->TryCreateConnection(A, B)) return FString::Printf(TEXT("TryCreateConnection false (%s)"), *Resp.Message.ToString());
	return FString();
}

FString UMutableGraphLibrary::SetPinDefaultValue(UEdGraphNode* Node, const FString& PinName, const FString& Value)
{
	UEdGraphPin* P = FindPinLoose(Node, PinName, EGPD_Input);
	if (!P) return FString::Printf(TEXT("input pin '%s' not found"), *PinName);
	const UEdGraphSchema* Schema = Node->GetGraph() ? Node->GetGraph()->GetSchema() : nullptr;
	if (Schema) Schema->TrySetDefaultValue(*P, Value); else P->DefaultValue = Value;
	return FString();
}

void UMutableGraphLibrary::ReconstructNode(UEdGraphNode* Node)
{
	if (Node) Node->ReconstructNode();
}

FString UMutableGraphLibrary::ExportNodesToText(const TArray<UEdGraphNode*>& Nodes)
{
	TSet<UObject*> Set;
	for (UEdGraphNode* N : Nodes) { if (N) { N->PrepareForCopying(); Set.Add(N); } }
	FString Text;
	FEdGraphUtilities::ExportNodesToText(Set, Text);
	return Text;
}

int32 UMutableGraphLibrary::ImportNodesFromText(UEdGraph* Graph, const FString& Text)
{
	if (!Graph) return -1;
	TSet<UEdGraphNode*> Imported;
	Graph->Modify();
	FEdGraphUtilities::ImportNodesFromText(Graph, Text, Imported);
	for (UEdGraphNode* N : Imported) { if (N) N->CreateNewGuid(); }
	Graph->NotifyGraphChanged();
	return Imported.Num();
}

void UMutableGraphLibrary::MarkModified(UObject* Asset)
{
	if (Asset) { Asset->Modify(); Asset->MarkPackageDirty(); }
}

FString UMutableGraphLibrary::DescribeSkeletalMesh(USkeletalMesh* Mesh)
{
	TSharedRef<FJsonObject> J = MakeShared<FJsonObject>();
	if (!Mesh) { J->SetStringField(TEXT("error"), TEXT("null mesh")); }
	else
	{
		J->SetStringField(TEXT("path"), Mesh->GetPathName());
		J->SetStringField(TEXT("class"), Mesh->GetClass()->GetName());
		J->SetStringField(TEXT("skeleton"), Mesh->GetSkeleton() ? Mesh->GetSkeleton()->GetPathName() : TEXT(""));
		J->SetStringField(TEXT("physics_asset"), Mesh->GetPhysicsAsset() ? Mesh->GetPhysicsAsset()->GetPathName() : TEXT(""));
		J->SetNumberField(TEXT("ref_skeleton_bones"), Mesh->GetRefSkeleton().GetNum());
		J->SetNumberField(TEXT("skeleton_asset_bones"), Mesh->GetSkeleton() ? Mesh->GetSkeleton()->GetReferenceSkeleton().GetNum() : -1);
		{
			TArray<TSharedPtr<FJsonValue>> Bones;
			for (int32 B = 0; B < Mesh->GetRefSkeleton().GetNum(); ++B) { Bones.Add(MakeShared<FJsonValueString>(Mesh->GetRefSkeleton().GetBoneName(B).ToString())); }
			J->SetArrayField(TEXT("bone_names"), Bones);
		}
		J->SetNumberField(TEXT("morph_targets"), Mesh->GetMorphTargets().Num());
		J->SetNumberField(TEXT("lod_info_num"), Mesh->GetLODNum());
		J->SetNumberField(TEXT("resource_size_exclusive_bytes"), (double)Mesh->GetResourceSizeBytes(EResourceSizeMode::Exclusive));
		J->SetNumberField(TEXT("resource_size_estimated_total_bytes"), (double)Mesh->GetResourceSizeBytes(EResourceSizeMode::EstimatedTotal));
		TArray<TSharedPtr<FJsonValue>> Mats;
		for (const FSkeletalMaterial& M : Mesh->GetMaterials())
		{
			Mats.Add(MakeShared<FJsonValueString>(M.MaterialSlotName.ToString() + TEXT(" -> ") + (M.MaterialInterface ? M.MaterialInterface->GetPathName() : TEXT("None"))));
		}
		J->SetArrayField(TEXT("materials"), Mats);
		TArray<TSharedPtr<FJsonValue>> AUD;
		if (const TArray<UAssetUserData*>* UD = Mesh->GetAssetUserDataArray())
		{
			for (UAssetUserData* D : *UD) { if (D) AUD.Add(MakeShared<FJsonValueString>(D->GetClass()->GetName())); }
		}
		J->SetArrayField(TEXT("asset_user_data"), AUD);

		TArray<TSharedPtr<FJsonValue>> RLods;
		if (FSkeletalMeshRenderData* RD = Mesh->GetResourceForRendering())
		{
			for (int32 L = 0; L < RD->LODRenderData.Num(); ++L)
			{
				const FSkeletalMeshLODRenderData& LD = RD->LODRenderData[L];
				TSharedRef<FJsonObject> O = MakeShared<FJsonObject>();
				O->SetNumberField(TEXT("lod"), L);
				O->SetNumberField(TEXT("vertices"), LD.GetNumVertices());
				O->SetNumberField(TEXT("uv_channels"), LD.GetNumTexCoords());
				O->SetNumberField(TEXT("color_vertices"), LD.StaticVertexBuffers.ColorVertexBuffer.GetNumVertices());
				O->SetNumberField(TEXT("max_bone_influences"), LD.GetVertexBufferMaxBoneInfluences());
				int32 Tris = 0;
				TArray<TSharedPtr<FJsonValue>> Secs;
				for (const FSkelMeshRenderSection& S : LD.RenderSections)
				{
					Tris += S.NumTriangles;
					TSharedRef<FJsonObject> SO = MakeShared<FJsonObject>();
					SO->SetNumberField(TEXT("material_index"), S.MaterialIndex);
					SO->SetNumberField(TEXT("triangles"), S.NumTriangles);
					SO->SetNumberField(TEXT("vertices"), S.NumVertices);
					SO->SetNumberField(TEXT("bone_map"), S.BoneMap.Num());
					SO->SetBoolField(TEXT("has_clothing"), S.HasClothingData());
					Secs.Add(MakeShared<FJsonValueObject>(SO));
				}
				O->SetNumberField(TEXT("triangles"), Tris);
				O->SetArrayField(TEXT("sections"), Secs);
				RLods.Add(MakeShared<FJsonValueObject>(O));
			}
		}
		J->SetArrayField(TEXT("render_lods"), RLods);

		TArray<TSharedPtr<FJsonValue>> ILods;
		if (FSkeletalMeshModel* IM = Mesh->GetImportedModel())
		{
			for (int32 L = 0; L < IM->LODModels.Num(); ++L)
			{
				const FSkeletalMeshLODModel& LM = IM->LODModels[L];
				TSharedRef<FJsonObject> O = MakeShared<FJsonObject>();
				O->SetNumberField(TEXT("lod"), L);
				O->SetNumberField(TEXT("vertices"), LM.NumVertices);
				O->SetNumberField(TEXT("uv_channels"), LM.NumTexCoords);
				int32 Tris = 0; for (const FSkelMeshSection& S : LM.Sections) { Tris += S.NumTriangles; }
				O->SetNumberField(TEXT("triangles"), Tris);
				O->SetNumberField(TEXT("sections"), LM.Sections.Num());
				O->SetBoolField(TEXT("has_mesh_description"), Mesh->HasMeshDescription(L));
				// Flat-shading fidelity (owner requirement: faceted look). For every triangle compare the face normal with
				// its three vertex normals; also count distinct positions to get the render-vertex split ratio.
				int64 TriTotal = 0, TriFlat = 0, TriDegenerate = 0;
				TSet<FVector3f> UniquePos;
				for (const FSkelMeshSection& S : LM.Sections)
				{
					for (const FSoftSkinVertex& V : S.SoftVertices) { UniquePos.Add(V.Position); }
				}
				for (const FSkelMeshSection& S : LM.Sections)
				{
					for (uint32 T = 0; T < S.NumTriangles; ++T)
					{
						const uint32 I0 = LM.IndexBuffer[S.BaseIndex + T * 3 + 0] - S.BaseVertexIndex;
						const uint32 I1 = LM.IndexBuffer[S.BaseIndex + T * 3 + 1] - S.BaseVertexIndex;
						const uint32 I2 = LM.IndexBuffer[S.BaseIndex + T * 3 + 2] - S.BaseVertexIndex;
						if (!S.SoftVertices.IsValidIndex(I0) || !S.SoftVertices.IsValidIndex(I1) || !S.SoftVertices.IsValidIndex(I2)) continue;
						const FSoftSkinVertex& A = S.SoftVertices[I0]; const FSoftSkinVertex& B = S.SoftVertices[I1]; const FSoftSkinVertex& C = S.SoftVertices[I2];
						FVector3f FN = FVector3f::CrossProduct(C.Position - A.Position, B.Position - A.Position);
						++TriTotal;
						if (FN.SizeSquared() < 1e-12f) { ++TriDegenerate; continue; }
						FN.Normalize();
						const FVector3f NA = FVector3f(A.TangentZ).GetSafeNormal(), NB = FVector3f(B.TangentZ).GetSafeNormal(), NC = FVector3f(C.TangentZ).GetSafeNormal();
						const float DA = FMath::Abs(FVector3f::DotProduct(FN, NA)), DB = FMath::Abs(FVector3f::DotProduct(FN, NB)), DC = FMath::Abs(FVector3f::DotProduct(FN, NC));
						if (DA > 0.995f && DB > 0.995f && DC > 0.995f) { ++TriFlat; }
					}
				}
				O->SetNumberField(TEXT("unique_positions"), UniquePos.Num());
				O->SetNumberField(TEXT("split_ratio_verts_per_position"), UniquePos.Num() ? double(LM.NumVertices) / UniquePos.Num() : 0.0);
				O->SetNumberField(TEXT("tris_checked"), (double)TriTotal);
				O->SetNumberField(TEXT("tris_flat_shaded"), (double)TriFlat);
				O->SetNumberField(TEXT("tris_degenerate"), (double)TriDegenerate);
				const int64 Nondegenerate = TriTotal - TriDegenerate;
				if (Nondegenerate > 0)
				{
					O->SetNumberField(TEXT("flat_fraction"), double(TriFlat) / Nondegenerate);
				}
				else
				{
					O->SetField(TEXT("flat_fraction"), MakeShared<FJsonValueNull>());
				}
				// Attribute fingerprints: are UV channels / vertex colours / weights preserved through generate+bake?
				{
					TSet<uint32> FullTuples, ColorSet; TArray<TSet<uint32>> UVSets; UVSets.SetNum(MAX_TEXCOORDS);
					double ColorSum[4] = {0, 0, 0, 0}; int64 NonWhite = 0;
					for (const FSkelMeshSection& S : LM.Sections)
					{
						for (const FSoftSkinVertex& V : S.SoftVertices)
						{
							uint32 H = GetTypeHash(V.Position);
							H = HashCombine(H, GetTypeHash(FVector3f(V.TangentZ)));
							for (uint32 U = 0; U < LM.NumTexCoords && U < MAX_TEXCOORDS; ++U) { const uint32 UH = GetTypeHash(V.UVs[U]); UVSets[U].Add(UH); H = HashCombine(H, UH); }
							const uint32 CH = GetTypeHash(V.Color.DWColor()); ColorSet.Add(CH); H = HashCombine(H, CH);
							for (int32 W = 0; W < MAX_TOTAL_INFLUENCES; ++W) { H = HashCombine(H, HashCombine(GetTypeHash(V.InfluenceBones[W]), GetTypeHash(V.InfluenceWeights[W]))); }
							FullTuples.Add(H);
							ColorSum[0] += V.Color.R; ColorSum[1] += V.Color.G; ColorSum[2] += V.Color.B; ColorSum[3] += V.Color.A;
							if (V.Color != FColor::White) ++NonWhite;
						}
					}
					O->SetNumberField(TEXT("distinct_full_vertex_tuples"), FullTuples.Num());
					O->SetNumberField(TEXT("distinct_colors"), ColorSet.Num());
					O->SetNumberField(TEXT("non_white_color_vertices"), (double)NonWhite);
					const double NV = FMath::Max<double>(1.0, LM.NumVertices);
					O->SetStringField(TEXT("mean_color_rgba"), FString::Printf(TEXT("%.2f,%.2f,%.2f,%.2f"), ColorSum[0] / NV, ColorSum[1] / NV, ColorSum[2] / NV, ColorSum[3] / NV));
					TArray<TSharedPtr<FJsonValue>> UVCounts;
					for (uint32 U = 0; U < LM.NumTexCoords && U < MAX_TEXCOORDS; ++U) { UVCounts.Add(MakeShared<FJsonValueNumber>(UVSets[U].Num())); }
					O->SetArrayField(TEXT("distinct_uvs_per_channel"), UVCounts);
				}
				int32 MaxInf = 0;
				for (const FSkelMeshSection& S : LM.Sections) { MaxInf = FMath::Max(MaxInf, S.MaxBoneInfluences); }
				O->SetNumberField(TEXT("max_bone_influences_model"), MaxInf);
				ILods.Add(MakeShared<FJsonValueObject>(O));
			}
		}
		J->SetArrayField(TEXT("imported_lods"), ILods);
	}
	FString Out;
	TSharedRef<TJsonWriter<>> W = TJsonWriterFactory<>::Create(&Out);
	FJsonSerializer::Serialize(J, W);
	return Out;
}


static void PumpOnce()
{
	UCustomizableObjectSystem* Sys = UCustomizableObjectSystem::GetInstanceChecked();
	if (Sys && Sys->GetPrivate()) { Sys->GetPrivate()->MainTick(/*bBlocking*/ true); }
	FTSTicker::GetCoreTicker().Tick(0.016f);
	FTaskGraphInterface::Get().ProcessThreadUntilIdle(ENamedThreads::GameThread);
	IStreamingManager::Get().UpdateResourceStreaming(0.016f, true);
	FAssetCompilingManager::Get().ProcessAsyncTasks();
	FPlatformProcess::Sleep(0.005f);
}

void UMutableGraphLibrary::PumpMutable(float Seconds)
{
	const double T0 = FPlatformTime::Seconds();
	while (FPlatformTime::Seconds() - T0 < Seconds) { PumpOnce(); }
}

FString UMutableGraphLibrary::UpdateInstanceBlocking(UCustomizableObjectInstance* Instance, float TimeoutSeconds, bool bUseBakingUpdate)
{
	TSharedRef<FJsonObject> J = MakeShared<FJsonObject>();
	if (!Instance) { J->SetStringField(TEXT("error"), TEXT("null instance")); }
	else
	{
		TSharedRef<bool> bDone = MakeShared<bool>(false);
		TSharedRef<int32> Result = MakeShared<int32>(-1);
		FInstanceUpdateNativeDelegate Delegate;
		Delegate.AddLambda([bDone, Result](const FUpdateContext& Ctx) { *bDone = true; *Result = (int32)Ctx.UpdateResult; });
		if (bUseBakingUpdate)
		{
			// Keep the input alive across callbacks, including an update that outlives the timeout.
			const auto Target = MakeShared<TStrongObjectPtr<UCustomizableObjectInstance>>(Instance);
			FCompileNativeDelegate Compiled = FCompileNativeDelegate::CreateLambda(
				[Target, Delegate, bDone, Result](const FCompileCallbackParams& Status) mutable
				{
					if (Status.bRequestFailed || Status.bErrors)
					{
						*Result = static_cast<int32>(EUpdateResult::Error);
						*bDone = true;
						return;
					}
					ScheduleInstanceUpdateForBaking(*Target->Get(), Delegate);
				});
			ScheduleCOCompilationForBaking(*Instance, Compiled);
		}
		else { Instance->UpdateSkeletalMeshAsyncResult(Delegate, /*bIgnoreCloseDist*/ true, /*bForceHighPriority*/ true); }
		const double T0 = FPlatformTime::Seconds();
		while (!*bDone && FPlatformTime::Seconds() - T0 < TimeoutSeconds) { PumpOnce(); }
		J->SetBoolField(TEXT("used_baking_update"), bUseBakingUpdate);
		J->SetBoolField(TEXT("has_any_skeletal_mesh"), Instance->HasAnySkeletalMesh());
		static const TCHAR* Names[] = { TEXT("Success"), TEXT("Warning"), TEXT("Error"), TEXT("ErrorOptimized"), TEXT("ErrorReplaced"), TEXT("ErrorDiscarded"), TEXT("Error16BitBoneIndex"), TEXT("ErrorUncompiled") };
		J->SetBoolField(TEXT("callback_fired"), *bDone);
		J->SetStringField(TEXT("result"), (*Result >= 0 && *Result < 8) ? Names[*Result] : TEXT("none/timeout"));
		J->SetNumberField(TEXT("seconds"), FPlatformTime::Seconds() - T0);
		TArray<TSharedPtr<FJsonValue>> Comps;
		for (const FName& CompName : Instance->GetComponentNames())
		{
			TSharedRef<FJsonObject> CO = MakeShared<FJsonObject>();
			CO->SetStringField(TEXT("name"), CompName.ToString());
			USkeletalMesh* M1 = Instance->GetComponentMeshSkeletalMesh(CompName);
			USkeletalMesh* M2 = Instance->GetSkeletalMeshComponentSkeletalMesh(CompName);
			CO->SetStringField(TEXT("GetComponentMeshSkeletalMesh"), M1 ? M1->GetPathName() : TEXT("null"));
			CO->SetStringField(TEXT("GetSkeletalMeshComponentSkeletalMesh"), M2 ? M2->GetPathName() : TEXT("null"));
			USkeletalMesh* M = M1 ? M1 : M2;
			CO->SetStringField(TEXT("mesh"), M ? DescribeSkeletalMesh(M) : TEXT("null"));
			TArray<TSharedPtr<FJsonValue>> Ov;
			for (UMaterialInterface* MI : Instance->GetSkeletalMeshComponentOverrideMaterials(CompName))
			{
				Ov.Add(MakeShared<FJsonValueString>(MI ? MI->GetPathName() + TEXT(" [") + MI->GetClass()->GetName() + TEXT("] parent=") + (MI->GetMaterial() ? MI->GetMaterial()->GetPathName() : TEXT("")) : TEXT("None")));
			}
			CO->SetArrayField(TEXT("override_materials"), Ov);
			Comps.Add(MakeShared<FJsonValueObject>(CO));
		}
		J->SetArrayField(TEXT("components"), Comps);
	}
	FString Out;
	TSharedRef<TJsonWriter<>> W = TJsonWriterFactory<>::Create(&Out);
	FJsonSerializer::Serialize(J, W);
	return Out;
}

FString UMutableGraphLibrary::BakeInstanceBlocking(UCustomizableObjectInstance* Instance, const FString& OutputPath, const FString& BaseName,
	bool bGenerateConstantMaterialInstances, bool bExportAllResources)
{
	TSharedRef<FJsonObject> J = MakeShared<FJsonObject>();
	if (!Instance) { J->SetStringField(TEXT("error"), TEXT("null instance")); }
	else
	{
		FBakingConfiguration Config;
		Config.OutputPath = OutputPath;
		Config.OutputFilesBaseName = BaseName;
		Config.bGenerateConstantMaterialInstancesOnBake = bGenerateConstantMaterialInstances;
		Config.bExportAllResourcesOnBake = bExportAllResources;
		Config.bReplaceRestrictedCharacters = true;
		TMap<UPackage*, const FResourceBakingData> Saved;
		const bool bOk = BakeCustomizableObjectInstance(*Instance, Config, /*bIsUnattendedExecution*/ true, Saved);
		J->SetBoolField(TEXT("ok"), bOk);
		TArray<TSharedPtr<FJsonValue>> Pk;
		for (const TPair<UPackage*, const FResourceBakingData>& P : Saved)
		{
			TSharedRef<FJsonObject> O = MakeShared<FJsonObject>();
			O->SetStringField(TEXT("package"), P.Key ? P.Key->GetName() : TEXT("null"));
			O->SetStringField(TEXT("prefix"), P.Value.Prefix);
			O->SetStringField(TEXT("resource"), P.Value.ResourceName);
			O->SetNumberField(TEXT("save_type"), (int32)P.Value.SaveResolutionType);
			Pk.Add(MakeShared<FJsonValueObject>(O));
		}
		J->SetArrayField(TEXT("packages"), Pk);
	}
	FString Out;
	TSharedRef<TJsonWriter<>> W = TJsonWriterFactory<>::Create(&Out);
	FJsonSerializer::Serialize(J, W);
	return Out;
}


int32 UMutableGraphLibrary::RemoveAllMorphTargets(USkeletalMesh* Mesh)
{
	if (!Mesh) return -1;
	TArray<FName> Names;
	for (UMorphTarget* M : Mesh->GetMorphTargets()) { if (M) Names.Add(M->GetFName()); }
	Mesh->Modify();
	Mesh->RemoveMorphTargets(Names, /*bInRebuildRenderMesh*/ true);
	Mesh->PostEditChange();
	Mesh->MarkPackageDirty();
	return Names.Num();
}

bool UMutableGraphLibrary::AddClassRedirect(const FString& OldClassPath, const FString& NewClassPath)
{
	TArray<FCoreRedirect> Redirects;
	Redirects.Emplace(ECoreRedirectFlags::Type_Class, OldClassPath, NewClassPath);
	return FCoreRedirects::AddRedirectList(Redirects, TEXT("MutableLabTools"));
}
